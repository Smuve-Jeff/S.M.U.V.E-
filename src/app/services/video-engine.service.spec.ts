import { TestBed } from '@angular/core/testing';
import { AudioEngineService } from './audio-engine.service';
import { CinemaSnapshot, VideoClip, VideoEngineService } from './video-engine.service';
import { AI_VFX_PRESETS } from './ai-vfx';
import { createDefaultCgiScene, resolveCgiFrame } from './cgi-scene';
import { makeWavBlobFromChannels } from '../testing/mocks/wav-fixture';

/**
 * The project snapshot is the only thing keeping a film or a broadcast rundown
 * alive across sessions, so it is tested as a real round trip: build an edit,
 * capture it, then restore it onto a *fresh* engine — the closest a unit test
 * gets to closing the tab and coming back.
 */
describe('VideoEngineService project snapshot', () => {
  /** A complete clip body; `addClip` supplies the id and the lane. */
  const clip = (
    overrides: Partial<Omit<VideoClip, 'id' | 'trackId'>> = {}
  ): Omit<VideoClip, 'id' | 'trackId'> => ({
    name: 'Take 1',
    url: 'blob:take-1',
    startTime: 10,
    duration: 5,
    offset: 0,
    type: 'video',
    effects: {
      upscale: false,
      bgRemoval: false,
      noiseReduction: false,
      brightness: 1,
      contrast: 1,
      filter: 'none',
      transition: 'cut',
      transitionDuration: 0.4,
      trimStart: 0,
      trimEnd: 0,
    },
    ...overrides,
  });

  /**
   * A brand-new engine, as a reopened app would build it. Resetting the module
   * between calls is what makes "fresh session" meaningful — the service is
   * `providedIn: 'root'`, so a plain `inject` would hand back the same instance
   * and a restore that never ran would still look like it worked.
   */
  const createEngine = (): VideoEngineService => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        VideoEngineService,
        { provide: AudioEngineService, useValue: { tempo: () => 120 } },
      ],
    });
    return TestBed.inject(VideoEngineService);
  };

  it('starts every project from the same four lanes', () => {
    const engine = createEngine();

    expect(engine.tracks().map((track) => track.id)).toEqual([
      't1',
      't2',
      't3',
      't4',
    ]);
    expect(engine.tracks().every((track) => track.clips.length === 0)).toBe(true);
  });

  describe('snapshot', () => {
    it('keeps media that outlives the session and drops what cannot', () => {
      const engine = createEngine();
      engine.addClip('t1', clip({ url: 'blob:take-1', name: 'Take' }));
      engine.addClip(
        't1',
        clip({ url: 'data:image/jpeg;base64,AAAA', name: 'Still' })
      );

      const urls = engine.snapshot().tracks[0].clips.map((entry) => entry.url);

      // A `blob:` url belongs to the document that minted it; a `data:` url
      // carries its own bytes, so only one of these can be reopened.
      expect(urls).toEqual(['', 'data:image/jpeg;base64,AAAA']);
    });

    it('records the audio bed so a reopened cut is not silent', () => {
      const engine = createEngine();
      engine.audioOverlay.set({
        name: 'score.wav',
        url: 'blob:bed',
        duration: 90,
        buffer: {} as AudioBuffer,
      });
      engine.setAudioOverlayVolume(0.35);
      engine.setAudioOverlayLoop(false);

      const snapshot = engine.snapshot();

      // The bytes live in the project's media store; what travels in the
      // snapshot is everything needed to put the bed back as it was mixed.
      expect(snapshot.audioOverlay).toEqual({
        name: 'score.wav',
        volume: 0.35,
        loop: false,
      });
    });

    it('records a bare cut as having no bed', () => {
      const engine = createEngine();

      expect(engine.snapshot().audioOverlay).toBeNull();
    });

    it('copies the edit so a later change cannot rewrite a saved project', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't1',
        clip({ url: 'data:image/jpeg;base64,AAAA' })
      );
      const snapshot = engine.snapshot();

      engine.updateClip(id, { name: 'Renamed' });
      engine.addMarker('Act 2', 30);
      engine.setLowerThird({ title: 'Host' });

      expect(snapshot.tracks[0].clips[0].name).toBe('Take 1');
      expect(snapshot.markers).toEqual([]);
      expect(snapshot.lowerThird.title).toBe('');
    });
  });

  describe('restore', () => {
    it('round-trips a whole edit onto a fresh engine', () => {
      const first = createEngine();
      first.setProductionMode('music');
      first.safeZoneEnabled.set(false);
      first.snapToBeat.set(true);
      first.setLowerThird({ enabled: true, title: 'Host', subtitle: 'Live' });
      first.addMarker('Verse', 12, 'section');
      first.addClip(
        't2',
        clip({ url: 'data:image/jpeg;base64,AAAA', name: 'Cue' })
      );
      first.seek(4);
      const snapshot = first.snapshot();

      const second = createEngine();
      const report = second.restore(snapshot);

      expect(second.productionMode()).toBe('music');
      expect(second.deliveryPreset().id).toBe(snapshot.deliveryPresetId);
      expect(second.safeZoneEnabled()).toBe(false);
      expect(second.snapToBeat()).toBe(true);
      expect(second.lowerThird()).toEqual({
        enabled: true,
        title: 'Host',
        subtitle: 'Live',
      });
      expect(second.markers().map((marker) => marker.label)).toEqual(['Verse']);
      expect(
        second.tracks().find((track) => track.id === 't2')!.clips[0].name
      ).toBe('Cue');
      expect(second.currentTime()).toBe(4);
      expect(report).toEqual({ clips: 1, markers: 1, clipsMissingMedia: 0 });
    });

    it('round-trips the Music Video Maker bar choice', () => {
      const first = createEngine();
      first.musicBarsPerPart.set(32);

      const snapshot = first.snapshot();
      expect(snapshot.musicBarsPerPart).toBe(32);

      const second = createEngine();
      second.restore(snapshot);
      expect(second.musicBarsPerPart()).toBe(32);
    });

    it('opens older projects at the default bar choice', () => {
      const first = createEngine();
      const snapshot: CinemaSnapshot = {
        ...first.snapshot(),
        musicBarsPerPart: undefined,
      };

      const second = createEngine();
      second.musicBarsPerPart.set(32);
      second.restore(snapshot);

      expect(second.musicBarsPerPart()).toBe(16);
    });

    it('rejects an unsupported stored bar count', () => {
      const engine = createEngine();
      const snapshot: CinemaSnapshot = {
        ...engine.snapshot(),
        musicBarsPerPart: 12 as CinemaSnapshot['musicBarsPerPart'],
      };

      engine.restore(snapshot);

      expect(engine.musicBarsPerPart()).toBe(16);
    });

    it('reports which clips came back without media', () => {
      const first = createEngine();
      first.addClip('t1', clip({ url: 'blob:take-1' }));
      first.addClip('t1', clip({ url: 'data:image/jpeg;base64,AAAA' }));
      const snapshot = first.snapshot();

      const second = createEngine();
      const report = second.restore(snapshot);

      expect(report.clips).toBe(2);
      expect(report.clipsMissingMedia).toBe(1);
    });

    it('does not count intentional storyboard overlays as missing media', () => {
      const engine = createEngine();
      const snapshot = engine.snapshot();
      snapshot.tracks[0].clips.push({
        ...clip({ url: '', type: 'overlay', note: 'AI staged shot' }),
        id: 'storyboard',
        trackId: 't1',
      });

      const report = engine.restore(snapshot);

      expect(report.clipsMissingMedia).toBe(0);
    });

    it('does not restore transport state and clamps the playhead', () => {
      const engine = createEngine();
      const snapshot: CinemaSnapshot = {
        ...engine.snapshot(),
        duration: 120,
        currentTime: 999,
      };

      engine.restore(snapshot);

      // A reopened project must not land mid-playback, and a playhead past the
      // end of a shorter record would leave the monitor showing nothing.
      expect(engine.isPlaying()).toBe(false);
      expect(engine.countdownRemaining()).toBeNull();
      expect(engine.duration()).toBe(120);
      expect(engine.currentTime()).toBe(120);
    });

    it('takes lane membership from the track a clip is stored on', () => {
      const engine = createEngine();
      const snapshot = engine.snapshot();
      snapshot.tracks[1].clips.push({
        ...clip({ url: 'data:image/jpeg;base64,AAAA' }),
        id: 'x1',
        // Deliberately wrong: the record claims a lane it is not stored on.
        trackId: 't1',
      });

      engine.restore(snapshot);

      const overlay = engine.tracks().find((track) => track.id === 't2')!;
      expect(overlay.clips).toHaveLength(1);
      expect(overlay.clips[0].trackId).toBe('t2');
      expect(
        engine.tracks().find((track) => track.id === 't1')!.clips
      ).toHaveLength(0);
    });

    it('never leaves the editor without a lane to drop a clip on', () => {
      const engine = createEngine();

      engine.restore({ ...engine.snapshot(), tracks: [] });

      expect(engine.tracks()).toHaveLength(4);
    });

    it('ignores an empty snapshot instead of clearing the open edit', () => {
      const engine = createEngine();
      engine.addMarker('Keep me', 5);

      const report = engine.restore(null);

      expect(engine.markers()).toHaveLength(1);
      expect(report).toEqual({ clips: 0, markers: 0, clipsMissingMedia: 0 });
    });

    it('sanitizes malformed clip placement instead of leaking it past the timeline', () => {
      const engine = createEngine();
      const snapshot = engine.snapshot();
      snapshot.tracks[0].clips.push({
        ...clip({ url: 'data:image/jpeg;base64,AAAA', startTime: -20, duration: 9999 }),
        id: 'malformed',
        trackId: 't1',
      });

      engine.restore(snapshot);

      const restored = engine.findClip('malformed')!;
      expect(restored.startTime).toBe(0);
      expect(restored.duration).toBe(engine.duration());
    });

    it('finds markers with a non-negative tolerance only', () => {
      const engine = createEngine();
      engine.addMarker('Scene', 10);

      expect(engine.markerNear(10.1, -1)).toBeNull();
      expect(engine.markerNear(10.1, 0.2)?.label).toBe('Scene');
    });

    it('splits trimmed clips at the active picture boundary', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't1',
        clip({ startTime: 0, duration: 10, offset: 4, effects: { ...clip().effects, trimStart: 2 } })
      );

      const rightIds = engine.splitClipsAt(6);
      const left = engine.findClip(id)!;
      const right = engine.findClip(rightIds[0])!;

      expect(rightIds).toHaveLength(1);
      expect(left.duration).toBe(6);
      expect(right.startTime).toBe(6);
      // Source time at the cut: offset 4 + head trim 2 + 4s of picture elapsed.
      expect(right.offset).toBe(10);
    });

    it('rebases and deep-clones CGI animation when a trimmed clip splits', () => {
      const engine = createEngine();
      const scene = createDefaultCgiScene();
      scene.animation = {
        version: 1,
        tracks: [
          {
            targetObjectId: 'cgi-torus',
            channel: 'position.x',
            keys: [
              { id: 'a', time: 0, value: 0, easing: 'linear' },
              { id: 'b', time: 4, value: 4, easing: 'linear' },
            ],
          },
        ],
      };
      const id = engine.addClip(
        't2',
        clip({
          name: 'CGI',
          url: '',
          type: 'overlay',
          source: 'ai',
          startTime: 0,
          duration: 4,
          effects: {
            ...clip().effects,
            trimStart: 1,
            cgiScene: scene,
          },
        }),
      );

      const rightIds = engine.splitClipsAt(2);
      const left = engine.findClip(id)!;
      const right = engine.findClip(rightIds[0])!;
      const leftAnimation = left.effects.cgiScene!.animation!;
      const rightAnimation = right.effects.cgiScene!.animation!;

      expect(left.duration).toBe(2);
      expect(right.startTime).toBe(2);
      // Visible split point is 2 − 0 − trimStart 1 = 1.
      expect(leftAnimation.tracks[0].keys.map((key) => key.value)).toEqual([
        0, 4,
      ]);
      expect(rightAnimation.tracks[0].keys).toMatchObject([
        { time: 0, value: 1 },
        { time: 3, value: 4 },
      ]);
      expect(leftAnimation.tracks[0].keys).not.toBe(
        rightAnimation.tracks[0].keys,
      );

      // Both sides show the same authored value on their first frame at the cut.
      expect(
        resolveCgiFrame(left.effects.cgiScene!, 1).objects[0].position[0],
      ).toBe(1);
      expect(
        resolveCgiFrame(right.effects.cgiScene!, 0).objects[0].position[0],
      ).toBe(1);

      leftAnimation.tracks[0].keys[0].value = 99;
      expect(rightAnimation.tracks[0].keys[0].value).toBe(1);
      expect(scene.animation.tracks[0].keys[0].value).toBe(0);
    });

    it('keeps the tail trim and rebases the CGI boundary with both trims set', () => {
      const engine = createEngine();
      const scene = createDefaultCgiScene();
      scene.animation = {
        version: 1,
        tracks: [
          {
            targetObjectId: 'cgi-torus',
            channel: 'position.x',
            keys: [
              { id: 'a', time: 0, value: 0, easing: 'linear' },
              { id: 'b', time: 2, value: 2, easing: 'linear' },
              { id: 'c', time: 5, value: 5, easing: 'linear' },
            ],
          },
        ],
      };
      const id = engine.addClip(
        't2',
        clip({
          name: 'CGI',
          url: '',
          type: 'overlay',
          source: 'ai',
          startTime: 0,
          duration: 10,
          effects: {
            ...clip().effects,
            trimStart: 2,
            trimEnd: 3,
            cgiScene: scene,
          },
        }),
      );

      // Active picture is 2s..7s; cut inside it at 4s.
      const rightIds = engine.splitClipsAt(4);
      const left = engine.findClip(id)!;
      const right = engine.findClip(rightIds[0])!;
      const rightAnimation = right.effects.cgiScene!.animation!;

      expect(left.duration).toBe(4);
      expect(left.effects.trimEnd).toBe(0);
      expect(right.startTime).toBe(4);
      // The right half owns the original out-point, not the whole clip length.
      expect(right.duration).toBe(6);
      expect(right.effects.trimStart).toBe(0);
      expect(right.effects.trimEnd).toBe(3);
      expect(right.duration - right.effects.trimStart! - right.effects.trimEnd!).toBe(3);

      // Visible split point is 4 - 0 - trimStart 2 = 2. The right half starts
      // with that authored value at local 0 and retains the tail key at local 3.
      expect(rightAnimation.tracks[0].keys).toMatchObject([
        { time: 0, value: 2 },
        { time: 3, value: 5 },
      ]);
      expect(
        resolveCgiFrame(left.effects.cgiScene!, 2).objects[0].position[0],
      ).toBe(2);
      expect(
        resolveCgiFrame(right.effects.cgiScene!, 0).objects[0].position[0],
      ).toBe(2);

      // Both halves own their animation, and the source scene is untouched.
      expect(rightAnimation.tracks[0].keys).not.toBe(
        left.effects.cgiScene!.animation!.tracks[0].keys,
      );
      rightAnimation.tracks[0].keys[1].value = 99;
      expect(scene.animation.tracks[0].keys[2].value).toBe(5);
    });

    it('carries CGI scene time so spin and camera survive a split', () => {
      const engine = createEngine();
      const scene = createDefaultCgiScene();
      scene.spin = 1;
      scene.cameraMove = 'push-in';
      const id = engine.addClip(
        't2',
        clip({
          name: 'CGI',
          url: '',
          type: 'overlay',
          source: 'ai',
          startTime: 2,
          duration: 10,
          effects: { ...clip().effects, cgiScene: scene },
        }),
      );

      // Cut at 6s: 4s into the clip's active picture.
      const rightIds = engine.splitClipsAt(6);
      const left = engine.findClip(id)!;
      const right = engine.findClip(rightIds[0])!;
      const leftScene = left.effects.cgiScene!;
      const rightScene = right.effects.cgiScene!;

      expect(rightScene.timeOffset).toBe(4);
      expect(leftScene.sequenceDuration).toBe(10);
      expect(rightScene.sequenceDuration).toBe(10);

      // The first frame after the cut is the last frame before it.
      const cut = resolveCgiFrame(leftScene, 4, 4);
      const resumed = resolveCgiFrame(rightScene, 0, 6);
      expect(resumed.objects[0].rotation[1]).toBeCloseTo(
        cut.objects[0].rotation[1],
        6,
      );
      expect(resumed.cameraPose.distance).toBeCloseTo(
        cut.cameraPose.distance,
        6,
      );

      // The resumed half still reaches the whole clip's end of the push.
      expect(
        resolveCgiFrame(rightScene, 6, 6).cameraPose.distance,
      ).toBeCloseTo(resolveCgiFrame(scene, 10, 10).cameraPose.distance, 6);
    });

    it('composes scene time across repeated splits', () => {
      const engine = createEngine();
      const scene = createDefaultCgiScene();
      scene.spin = 1;
      const id = engine.addClip(
        't2',
        clip({
          name: 'CGI',
          url: '',
          type: 'overlay',
          source: 'ai',
          startTime: 0,
          duration: 12,
          effects: { ...clip().effects, cgiScene: scene },
        }),
      );

      const middleId = engine.splitClipsAt(4)[0];
      const lastId = engine.splitClipsAt(8)[0];
      const first = engine.findClip(id)!;
      const middle = engine.findClip(middleId)!;
      const last = engine.findClip(lastId)!;

      expect(first.effects.cgiScene!.timeOffset ?? 0).toBe(0);
      expect(middle.effects.cgiScene!.timeOffset).toBe(4);
      expect(last.effects.cgiScene!.timeOffset).toBe(8);
      for (const part of [first, middle, last]) {
        expect(part.effects.cgiScene!.sequenceDuration).toBe(12);
      }

      // Spin is a function of carried time, so each cut is seamless.
      expect(
        resolveCgiFrame(middle.effects.cgiScene!, 0, 4).objects[0].rotation[1],
      ).toBeCloseTo(
        resolveCgiFrame(first.effects.cgiScene!, 4, 4).objects[0].rotation[1],
        6,
      );
      expect(
        resolveCgiFrame(last.effects.cgiScene!, 0, 4).objects[0].rotation[1],
      ).toBeCloseTo(
        resolveCgiFrame(middle.effects.cgiScene!, 4, 4).objects[0].rotation[1],
        6,
      );
    });

    it('upgrades a v1 snapshot instead of refusing it', () => {
      const engine = createEngine();
      engine.addClip('t1', clip({ url: 'data:image/jpeg;base64,AAAA' }));
      const snapshot = engine.snapshot();
      // Rewrite the record as the previous release wrote it: no motion, no
      // speed and no FX rack anywhere on the clip.
      (snapshot as { version: number }).version = 1;
      delete (snapshot.tracks[0].clips[0].effects as Record<string, unknown>)
        .motion;
      delete (snapshot.tracks[0].clips[0].effects as Record<string, unknown>)
        .speed;
      delete (snapshot.tracks[0].clips[0].effects as Record<string, unknown>).fx;

      const report = engine.restore(snapshot);
      const restored = engine.tracks()[0].clips[0];

      expect(report.clips).toBe(1);
      expect(restored.effects.motion).toBe('none');
      expect(restored.effects.speed).toBe(1);
      expect(restored.effects.fx).toEqual([]);
    });

    it('drops FX entries a record could not have meant', () => {
      const engine = createEngine();
      const snapshot = engine.snapshot();
      snapshot.tracks[0].clips.push({
        ...clip({ url: 'data:image/jpeg;base64,AAAA' }),
        id: 'graded',
        trackId: 't1',
        effects: {
          ...clip().effects,
          speed: 900,
          fx: [
            { id: 'vignette', value: 0.5 },
            { id: 'not-an-effect', value: 0.5 },
            { id: 'film-grain', value: Number.NaN },
            { id: 'glow', value: 0 },
          ] as never,
        },
      });

      engine.restore(snapshot);
      const restored = engine.findClip('graded')!;

      expect(restored.effects.fx).toEqual([{ id: 'vignette', value: 0.5 }]);
      expect(restored.effects.speed).toBe(4);
    });

    it('restores a CGI scene through the same sanitizer as the renderer', () => {
      const engine = createEngine();
      const snapshot = engine.snapshot();
      snapshot.tracks[1].clips.push({
        ...clip({ name: 'CGI', url: '' }),
        id: 'cgi',
        trackId: 't2',
        type: 'overlay',
        source: 'ai',
        effects: {
          ...clip().effects,
          cgiScene: {
            ...createDefaultCgiScene(),
            lightIntensity: 999,
            cameraMove: 'not-a-move' as never,
            objects: [
              {
                id: 'cube',
                name: 'Cube',
                kind: 'cube',
                color: '#FF0000',
                position: [99, 0, 0],
                scale: 1,
                spin: 1,
              },
              { kind: 'model' } as never,
            ],
          },
        },
      });

      engine.restore(snapshot);
      const restored = engine.findClip('cgi')!;

      expect(restored.effects.cgiScene?.lightIntensity).toBe(4);
      expect(restored.effects.cgiScene?.cameraMove).toBe('orbit-left');
      expect(restored.effects.cgiScene?.objects).toHaveLength(1);
      expect(restored.effects.cgiScene?.objects[0].color).toBe('#ff0000');
      expect(restored.effects.cgiScene?.objects[0].position).toEqual([20, 0, 0]);
    });
  });

  describe('edit operations', () => {
    it('ripple-deletes a clip and closes the gap on its own lane only', () => {
      const engine = createEngine();
      const first = engine.addClip(
        't1',
        clip({ url: 'data:image/jpeg;base64,AAAA', startTime: 0, duration: 4 })
      );
      engine.addClip(
        't1',
        clip({ url: 'data:image/jpeg;base64,AAAA', startTime: 4, duration: 4 })
      );
      const cue = engine.addClip(
        't4',
        clip({ url: 'data:image/jpeg;base64,AAAA', startTime: 4, duration: 4 })
      );

      const shifted = engine.rippleDeleteClip(first);

      expect(shifted).toBe(1);
      expect(engine.findClip(first)).toBeNull();
      expect(engine.findClip(cue)!.startTime).toBe(4);
      expect(engine.tracks()[0].clips[0].startTime).toBe(0);
    });

    it('keeps a frame nudge off the beat grid when snapping is armed', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't1',
        clip({ url: 'data:image/jpeg;base64,AAAA', startTime: 2, duration: 4 })
      );
      engine.snapToBeat.set(true);

      // Snapped, the nudge lands back on the bar it started from.
      expect(engine.moveClip(id, { startTime: 2 + 1 / 30 })).toBe(true);
      expect(engine.findClip(id)!.startTime).toBe(2);

      expect(engine.moveClip(id, { startTime: 2 + 1 / 30, snap: false })).toBe(
        true
      );
      expect(engine.findClip(id)!.startTime).toBeCloseTo(2 + 1 / 30, 6);
    });

    it('leaves an off-grid start alone when a clip changes lane', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't1',
        clip({ url: 'data:image/jpeg;base64,AAAA', startTime: 2 + 1 / 30, duration: 4 })
      );
      engine.snapToBeat.set(true);

      expect(engine.moveClip(id, { trackId: 't2' })).toBe(true);

      // Re-homing a clip is not an edit in time: the beat grid must not pull
      // a frame-nudged clip back onto the bar on its way to another lane.
      expect(engine.findClip(id)!.trackId).toBe('t2');
      expect(engine.findClip(id)!.startTime).toBeCloseTo(2 + 1 / 30, 6);
    });

    it('trims a clip edge without moving or shortening its block', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't1',
        clip({ url: 'data:image/jpeg;base64,AAAA', startTime: 2, duration: 10 })
      );

      expect(engine.setClipTrim(id, 'start', 1.5)).toBe(true);
      expect(engine.findClip(id)!.effects.trimStart).toBe(1.5);
      expect(engine.findClip(id)!.startTime).toBe(2);
      expect(engine.findClip(id)!.duration).toBe(10);

      expect(engine.setClipTrim(id, 'end', 2)).toBe(true);
      expect(engine.findClip(id)!.effects.trimEnd).toBe(2);

      // The playing span can never collapse below the minimum.
      expect(engine.setClipTrim(id, 'start', 99)).toBe(true);
      const clamped = engine.findClip(id)!;
      expect(
        clamped.duration - clamped.effects.trimStart - clamped.effects.trimEnd
      ).toBeGreaterThanOrEqual(0.05 - 1e-6);
    });

    it('refuses to trim a clip on a locked lane', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't1',
        clip({ url: 'data:image/jpeg;base64,AAAA', startTime: 0, duration: 4 })
      );
      engine.tracks.update((tracks) =>
        tracks.map((track) =>
          track.id === 't1' ? { ...track, locked: true } : track
        )
      );

      expect(engine.setClipTrim(id, 'start', 1)).toBe(false);
      expect(engine.findClip(id)!.effects.trimStart).toBe(0);
    });

    it('refuses to ripple a locked lane', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't1',
        clip({ url: 'data:image/jpeg;base64,AAAA', startTime: 0, duration: 4 })
      );
      engine.tracks.update((tracks) =>
        tracks.map((track) =>
          track.id === 't1' ? { ...track, locked: true } : track
        )
      );

      expect(engine.rippleDeleteClip(id)).toBe(-1);
      expect(engine.findClip(id)).not.toBeNull();
    });

    it('cuts a lane into one scene card per marker', () => {
      const engine = createEngine();
      engine.applyDeliveryPreset('movie-festival-master');
      engine.addMarker('Act I', 0, 'act');
      engine.addMarker('Act II', 30, 'act');
      engine.addMarker('Act III', 60, 'act');

      const created = engine.cutLaneIntoScenes('t1', 'act');
      const cards = engine.tracks()[0].clips;

      expect(created).toBe(3);
      expect(cards.map((card) => card.name)).toEqual([
        'Act I',
        'Act II',
        'Act III',
      ]);
      // Cards tile the timeline without a gap, so nothing is left uncovered.
      expect(cards[0].startTime).toBe(0);
      expect(cards[1].startTime).toBe(cards[0].startTime + cards[0].duration);
    });

    it('does not cut a lane into scenes with no markers to cut on', () => {
      const engine = createEngine();

      expect(engine.cutLaneIntoScenes('t1', 'act')).toBe(0);
      expect(engine.tracks()[0].clips).toHaveLength(0);
    });

    it('grades every clip on the timeline in one pass', () => {
      const engine = createEngine();
      engine.addClip('t1', clip({ url: 'data:image/jpeg;base64,AAAA' }));
      engine.addClip('t2', clip({ url: 'data:image/jpeg;base64,AAAA' }));

      expect(engine.gradeAllClips('noir')).toBe(2);
      expect(
        engine
          .tracks()
          .flatMap((track) => track.clips)
          .every((entry) => entry.effects.filter === 'noir')
      ).toBe(true);
    });

    it('sets an FX dial everywhere and clears it at zero', () => {
      const engine = createEngine();
      engine.addClip('t1', clip({ url: 'data:image/jpeg;base64,AAAA' }));

      expect(engine.applyEffectToAllClips('vignette', 0.4)).toBe(1);
      expect(engine.tracks()[0].clips[0].effects.fx).toEqual([
        { id: 'vignette', value: 0.4 },
      ]);

      expect(engine.applyEffectToAllClips('vignette', 0)).toBe(1);
      expect(engine.tracks()[0].clips[0].effects.fx).toEqual([]);
    });
  });

  describe('source-time mapping', () => {
    it('skips the trimmed head, scales by speed and never goes negative', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't1',
        clip({
          url: 'data:image/jpeg;base64,AAAA',
          offset: 10,
          duration: 20,
          effects: { ...clip().effects, trimStart: 2, speed: 2 },
        })
      );
      const entry = engine.findClip(id)!;

      // 3s into the picture: offset 10 + trim 2 + (3s × 2×) = 18.
      expect(engine.resolveSourceTime(entry, 3)).toBe(18);
      // Behind the picture the mapping runs back through the head trim, so it
      // lands on 2 — a real source time, not the clamp.
      expect(engine.resolveSourceTime(entry, -5)).toBe(2);
      // Far enough back to go negative, it floors at 0 rather than seeking to a
      // negative source time the decoder would reject.
      expect(engine.resolveSourceTime(entry, -20)).toBe(0);
    });

    it('clamps a speed a record could not have rendered', () => {
      const engine = createEngine();

      expect(engine.clampSpeed(0.01)).toBe(0.25);
      expect(engine.clampSpeed(100)).toBe(4);
      expect(engine.clampSpeed(undefined)).toBe(1);
    });

    it('preserves the trimmed source span when a video speed changes', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't1',
        clip({
          url: 'data:video/webm;base64,AAAA',
          startTime: 10,
          duration: 12,
          offset: 5,
          effects: { ...clip().effects, trimStart: 2, trimEnd: 2, speed: 1 },
        })
      );

      engine.updateClip(id, {
        effects: { ...engine.findClip(id)!.effects, speed: 2 },
      });

      const fast = engine.findClip(id)!;
      expect(fast.duration).toBe(8);
      expect(fast.startTime).toBe(10);
      expect(fast.effects.trimStart).toBe(2);
      expect(fast.effects.trimEnd).toBe(2);
      // The active 4s portion now spans the same 8s of source media.
      expect(engine.resolveSourceTime(fast, fast.duration - 4)).toBe(15);
    });

    it('does not resize a still when its speed metadata changes', () => {
      const engine = createEngine();
      const id = engine.addClip(
        't2',
        clip({ type: 'image', duration: 6, effects: { ...clip().effects, speed: 1 } })
      );

      engine.updateClip(id, {
        effects: { ...engine.findClip(id)!.effects, speed: 2 },
      });

      expect(engine.findClip(id)!.duration).toBe(6);
    });

  });
});

/**
 * The transport is started from several places — the play button, a cue
 * countdown, the export window, the post-capture handoff — so `play()` has to
 * survive being called on an already-running timeline. Two loops advancing the
 * same clock run the edit at double speed until one of them is cancelled, and
 * the second loop leaks past every `pause()`.
 */
describe('VideoEngineService transport', () => {
  const createEngine = (): VideoEngineService => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        VideoEngineService,
        { provide: AudioEngineService, useValue: { tempo: () => 120 } },
      ],
    });
    return TestBed.inject(VideoEngineService);
  };

  /** Deterministic animation frames — the loop only runs when asked to. */
  const countFrames = () => {
    const globals = globalThis as any;
    const original = {
      raf: globals.requestAnimationFrame,
      caf: globals.cancelAnimationFrame,
    };
    const raf = jest.fn().mockReturnValue(1);
    globals.requestAnimationFrame = raf;
    globals.cancelAnimationFrame = jest.fn();
    return {
      raf,
      restore: () => {
        globals.requestAnimationFrame = original.raf;
        globals.cancelAnimationFrame = original.caf;
      },
    };
  };

  it('does not start a second animation loop when play is called again', () => {
    const frames = countFrames();
    try {
      const engine = createEngine();

      engine.play();
      engine.play();

      expect(engine.isPlaying()).toBe(true);
      expect(frames.raf).toHaveBeenCalledTimes(1);
    } finally {
      frames.restore();
    }
  });

  it('still plays after a pause', () => {
    const frames = countFrames();
    try {
      const engine = createEngine();

      engine.play();
      engine.pause();
      engine.play();

      expect(engine.isPlaying()).toBe(true);
      expect(frames.raf).toHaveBeenCalledTimes(2);
    } finally {
      frames.restore();
    }
  });

  it('stops on the exact timeline end instead of wrapping to zero', () => {
    const globals = globalThis as any;
    const original = {
      raf: globals.requestAnimationFrame,
      caf: globals.cancelAnimationFrame,
    };
    let callback: FrameRequestCallback | undefined;
    globals.requestAnimationFrame = jest.fn((next: FrameRequestCallback) => {
      callback = next;
      return 1;
    });
    globals.cancelAnimationFrame = jest.fn();
    const now = jest.spyOn(performance, 'now').mockReturnValue(1000);
    try {
      const engine = createEngine();
      engine.duration.set(1);
      engine.seek(0.9);
      engine.play();

      callback?.(1200);

      expect(engine.currentTime()).toBe(1);
      expect(engine.isPlaying()).toBe(false);
    } finally {
      now.mockRestore();
      globals.requestAnimationFrame = original.raf;
      globals.cancelAnimationFrame = original.caf;
    }
  });

  it('wraps to the start and keeps playing when the timeline loop is on', () => {
    const globals = globalThis as any;
    const original = {
      raf: globals.requestAnimationFrame,
      caf: globals.cancelAnimationFrame,
    };
    let callback: FrameRequestCallback | undefined;
    globals.requestAnimationFrame = jest.fn((next: FrameRequestCallback) => {
      callback = next;
      return 1;
    });
    globals.cancelAnimationFrame = jest.fn();
    const now = jest.spyOn(performance, 'now').mockReturnValue(1000);
    try {
      const engine = createEngine();
      engine.duration.set(1);
      engine.seek(0.9);
      engine.loopPlayback.set(true);
      engine.play();

      callback?.(1200);

      expect(engine.currentTime()).toBe(0);
      expect(engine.isPlaying()).toBe(true);
      expect(globals.requestAnimationFrame).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
      globals.requestAnimationFrame = original.raf;
      globals.cancelAnimationFrame = original.caf;
    }
  });
});

/**
 * The audio overlay is the bed a music video or a scored scene is cut to, so it
 * is tested on the transport: it must start with the picture, stop with it, and
 * re-cue when the playhead moves — a bed that drifts out of sync is worse than
 * no bed at all.
 */
describe('VideoEngineService audio overlay', () => {
  type FakeNode = {
    connect: jest.Mock;
    disconnect: jest.Mock;
    start: jest.Mock;
    stop: jest.Mock;
  };

  const createHarness = () => {
    const sources: (FakeNode & { buffer: unknown; loop: boolean })[] = [];
    const gains: (FakeNode & {
      gain: { value: number; setTargetAtTime: jest.Mock };
    })[] = [];
    const mediaSources: (FakeNode & { media: unknown })[] = [];
    const masterGain = { connect: jest.fn(), disconnect: jest.fn() };

    const audio = {
      tempo: () => 120,
      masterGain,
      ctx: {
        currentTime: 0,
        createBufferSource: jest.fn(() => {
          const source = {
            buffer: null as unknown,
            loop: false,
            connect: jest.fn(),
            disconnect: jest.fn(),
            start: jest.fn(),
            stop: jest.fn(),
          };
          sources.push(source);
          return source;
        }),
        createGain: jest.fn(() => {
          const gain = {
            gain: { value: 1, setTargetAtTime: jest.fn() },
            connect: jest.fn(),
            disconnect: jest.fn(),
            start: jest.fn(),
            stop: jest.fn(),
          };
          gains.push(gain);
          return gain;
        }),
        createMediaElementSource: jest.fn((media: unknown) => {
          const node = {
            media,
            connect: jest.fn(),
            disconnect: jest.fn(),
            start: jest.fn(),
            stop: jest.fn(),
          };
          mediaSources.push(node);
          return node;
        }),
        decodeAudioData: jest.fn(async () => ({ duration: 30 })),
      },
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        VideoEngineService,
        { provide: AudioEngineService, useValue: audio },
      ],
    });

    return {
      engine: TestBed.inject(VideoEngineService),
      audio,
      sources,
      gains,
      mediaSources,
      masterGain,
    };
  };

  const picked = (name = 'bed.mp3'): File =>
    ({
      name,
      arrayBuffer: async () => new ArrayBuffer(8),
    }) as unknown as File;

  beforeEach(() => {
    jest
      .spyOn(URL, 'createObjectURL')
      .mockImplementation((file: Blob | MediaSource) => `blob:${(file as File).name}`);
    jest.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    jest
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation(() => 0 as unknown as number);
    jest
      .spyOn(globalThis, 'cancelAnimationFrame')
      .mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('decodes a picked file as the bed and keeps its name and length', async () => {
    const { engine } = createHarness();

    const overlay = await engine.loadAudioOverlay(picked('song.wav'));

    expect(overlay.name).toBe('song.wav');
    expect(overlay.duration).toBe(30);
    expect(engine.audioOverlay()?.url).toBe('blob:song.wav');
  });

  it('starts the bed with the picture and stops it with the transport', async () => {
    const { engine, sources, masterGain: _masterGain } = createHarness();
    await engine.loadAudioOverlay(picked());

    engine.play();
    expect(sources).toHaveLength(1);
    expect(sources[0].start).toHaveBeenCalledWith(0, 0);
    expect(sources[0].loop).toBe(true);

    engine.pause();
    expect(sources[0].stop).toHaveBeenCalled();
  });

  it('re-cues the bed when the playhead moves mid-take', async () => {
    const { engine, sources } = createHarness();
    await engine.loadAudioOverlay(picked());
    engine.play();

    engine.seek(12);

    // The first source is stopped and a second one starts 12s into the file.
    expect(sources[0].stop).toHaveBeenCalled();
    expect(sources[1].start).toHaveBeenCalledWith(0, 12);
  });

  it('ramps the bed level live and clamps it to the fader range', async () => {
    const { engine, gains } = createHarness();
    await engine.loadAudioOverlay(picked());
    engine.play();

    engine.setAudioOverlayVolume(0.35);
    expect(engine.audioOverlayVolume()).toBe(0.35);
    expect(gains[0].gain.setTargetAtTime).toHaveBeenCalledWith(
      0.35,
      expect.any(Number),
      expect.any(Number)
    );

    engine.setAudioOverlayVolume(4);
    expect(engine.audioOverlayVolume()).toBe(1);
    engine.setAudioOverlayVolume(-2);
    expect(engine.audioOverlayVolume()).toBe(0);
  });

  it('leaves a one-shot bed silent once the playhead is past its end', async () => {
    const { engine, sources } = createHarness();
    await engine.loadAudioOverlay(picked());
    engine.setAudioOverlayLoop(false);

    engine.seek(45);
    engine.play();

    expect(sources).toHaveLength(0);
  });

  it('releases the bed blob and the source when the overlay is cleared', async () => {
    const { engine, sources } = createHarness();
    await engine.loadAudioOverlay(picked('bed.m4a'));
    engine.play();

    engine.clearAudioOverlay();

    expect(sources[0].stop).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:bed.m4a');
    expect(engine.audioOverlay()).toBeNull();
  });

  it('streams a readable WAV bed without decoding it first', async () => {
    const { engine, audio, gains, mediaSources, masterGain } = createHarness();
    const sampleRate = 8000;
    const frames = sampleRate * 2;
    const samples = new Float32Array(frames);
    const clickSamples = Math.round(sampleRate * 0.012);
    for (let time = 0.5; time < 2; time += 0.5) {
      const start = Math.round(time * sampleRate);
      for (let i = 0; i < clickSamples && start + i < frames; i += 1) {
        const decay = Math.exp(-i / (sampleRate * 0.002));
        samples[start + i] += Math.sin(i * 1.9) * 0.9 * decay;
      }
    }
    const blob = makeWavBlobFromChannels([Array.from(samples)], sampleRate);
    (blob as unknown as { name: string }).name = 'click.wav';
    const file = blob as unknown as File;

    const elements: FakeAudioElement[] = [];
    class FakeAudioElement {
      loop = false;
      preload = '';
      volume = 1;
      currentTime = 0;
      readyState = 4;
      play = jest.fn(async () => undefined);
      pause = jest.fn();
      constructor(public src: string) {
        elements.push(this);
      }
    }
    const originalAudio = (globalThis as { Audio?: unknown }).Audio;
    (globalThis as { Audio?: unknown }).Audio = FakeAudioElement;
    try {
      const overlay = await engine.loadAudioOverlay(file);

      expect(audio.ctx.decodeAudioData).not.toHaveBeenCalled();
      expect(overlay.duration).toBeCloseTo(2, 3);
      expect(overlay.buffer).toBeUndefined();
      expect(engine.audioOverlay()?.url).toBe('blob:click.wav');
      expect(engine.audioTransients()?.hits.length).toBeGreaterThan(0);

      engine.play();
      expect(elements).toHaveLength(1);
      expect(mediaSources).toHaveLength(1);
      expect(elements[0].src).toBe('blob:click.wav');
      expect(elements[0].loop).toBe(true);
      expect(elements[0].play).toHaveBeenCalled();
      expect(mediaSources[0].connect).toHaveBeenCalledWith(gains[0]);
      expect(gains[0].gain.value).toBe(0.8);
      expect(gains[0].connect).toHaveBeenCalledWith(masterGain);

      engine.seek(1.25);
      expect(elements).toHaveLength(2);
      expect(elements[0].pause).toHaveBeenCalled();
      expect(mediaSources[0].disconnect).toHaveBeenCalled();
      expect(elements[1].currentTime).toBeCloseTo(1.25, 5);
      expect(elements[1].play).toHaveBeenCalled();

      engine.pause();
      expect(elements[1].pause).toHaveBeenCalled();
      expect(mediaSources[1].disconnect).toHaveBeenCalled();
    } finally {
      if (originalAudio === undefined) {
        delete (globalThis as { Audio?: unknown }).Audio;
      } else {
        (globalThis as { Audio?: unknown }).Audio = originalAudio;
      }
    }
  });
});

describe('VideoEngineService clip keyframes', () => {
  const createEngine = (): VideoEngineService => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        VideoEngineService,
        { provide: AudioEngineService, useValue: { tempo: () => 120 } },
      ],
    });
    return TestBed.inject(VideoEngineService);
  };

  it('adds, evaluates and clears keyframes on a clip', () => {
    const engine = createEngine();
    const id = engine.addClip('t1', {
      name: 'Zoom take', url: 'blob:x', startTime: 0, duration: 4, offset: 0,
      type: 'video', effects: {} as never,
    } as never);

    expect(engine.addClipKeyframe(id, { id: 'a', time: 0, property: 'scale', value: 1, easing: 'linear' })).toBe(true);
    expect(engine.addClipKeyframe(id, { id: 'b', time: 2, property: 'scale', value: 2, easing: 'linear' })).toBe(true);
    expect(engine.addClipKeyframe('missing', { id: 'c', time: 0, property: 'scale', value: 1, easing: 'linear' })).toBe(false);

    const clip = engine.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!;
    expect(engine.getClipTransform(clip, 1).scale).toBeCloseTo(1.5);
    expect(engine.getClipTransform(clip, 0).opacity).toBe(1);

    expect(engine.setKeyframeEasing(id, 'b', 'ease-in')).toBe(true);
    expect(engine.setKeyframeEasing('missing', 'b', 'ease-in')).toBe(false);
    const eased = engine.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!;
    expect(eased.effects.keyframes!.find((k) => k.id === 'b')!.easing).toBe('ease-in');

    expect(engine.removeClipKeyframe(id, 'a')).toBe(true);
    const afterRemove = engine.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!;
    expect(engine.getClipTransform(afterRemove, 0).scale).toBe(2); // first remaining keyframe holds

    expect(engine.clearClipKeyframes(id)).toBe(true);
    const cleared = engine.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!;
    expect(cleared.effects.keyframes).toEqual([]);
    expect(engine.getClipTransform(cleared, 1)).toEqual({
      positionX: 0, positionY: 0, scale: 1, opacity: 1, rotation: 0,
    });
  });

  it('round-trips chroma key, mask and PiP through snapshot/restore', () => {
    const engine = createEngine();
    const id = engine.addClip('t1', {
      name: 'Keyed', url: 'blob:z', startTime: 0, duration: 3, offset: 0,
      type: 'video', effects: {} as never,
    } as never);
    engine.updateClip(id, {
      effects: {
        ...(engine.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!.effects),
        chromaKey: { enabled: true, preset: 'blue', keyColor: [0, 0, 255], similarity: 0.4, smoothness: 0.2, spill: 0.5 },
        mask: { shape: 'ellipse', x: 0.5, y: 0.5, w: 0.3, h: 0.2, angle: 0, feather: 12, invert: true },
        pip: { enabled: true, preset: 'top-left', size: 0.25 },
      },
    } as never);

    const snapshot = engine.snapshot();
    const fresh = createEngine();
    fresh.restore(snapshot as never);
    const restored = fresh.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!;
    expect(restored.effects.chromaKey).toMatchObject({ preset: 'blue', similarity: 0.4 });
    expect(restored.effects.mask).toMatchObject({ shape: 'ellipse', invert: true, feather: 12 });
    expect(restored.effects.pip).toMatchObject({ enabled: true, preset: 'top-left', size: 0.25 });
  });

  it('integrates a speed curve in resolveSourceTime and round-trips captions', () => {
    const engine = createEngine();
    const id = engine.addClip('t1', {
      name: 'Ramp', url: 'blob:r', startTime: 0, duration: 10, offset: 0,
      type: 'video', effects: {} as never,
    } as never);
    engine.updateClip(id, {
      effects: {
        ...(engine.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!.effects),
        speedCurve: [
          { time: 0, speed: 1 },
          { time: 4, speed: 1 },
          { time: 5.5, speed: 4 },
          { time: 7, speed: 1 },
          { time: 10, speed: 1 },
        ],
      },
    } as never);
    const clip = engine.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!;
    expect(engine.resolveSourceTime(clip, 7)).toBeCloseTo(11.5);
    expect(engine.resolveClipRate(clip, 5.5)).toBe(4);

    engine.addCaption(1, 3, 'Hello world');
    expect(engine.captionAt(2)?.text).toBe('Hello world');
    expect(engine.captionAt(4)).toBeNull();

    const snapshot = engine.snapshot();
    const fresh = createEngine();
    fresh.restore(snapshot as never);
    expect(fresh.captionAt(2)?.text).toBe('Hello world');
    const restored = fresh.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!;
    expect(restored.effects.speedCurve).toHaveLength(5);
    expect(fresh.resolveSourceTime(restored, 7)).toBeCloseTo(11.5);
  });

  it('generates captions from the voiceover lane', () => {
    const engine = createEngine();
    engine.addClip('t3', {
      name: 'Narration', url: '', startTime: 2, duration: 4, offset: 0,
      type: 'overlay',
      effects: { voiceover: { text: 'Welcome to the show', voice: 'Deep Bass (Male)', rendered: true } } as never,
    } as never);
    expect(engine.generateCaptionsFromVoiceovers()).toBe(1);
    expect(engine.captionAt(3)?.text).toBe('Welcome to the show');
  });

  it('freezes, reverses and switches multicam angles', () => {
    const engine = createEngine();
    const freezeId = engine.addClip('t1', {
      name: 'Freeze', url: 'blob:f', startTime: 0, duration: 10, offset: 0,
      type: 'video', effects: {} as never,
    } as never);
    engine.updateClip(freezeId, {
      effects: {
        ...(engine.tracks().flatMap((t) => t.clips).find((c) => c.id === freezeId)!.effects),
        freezeAt: 3,
      },
    } as never);
    const frozen = engine.tracks().flatMap((t) => t.clips).find((c) => c.id === freezeId)!;
    expect(engine.resolveSourceTime(frozen, 8)).toBe(engine.resolveSourceTime(frozen, 3));
    expect(engine.resolveSourceTime(frozen, 8)).toBe(3);

    const revId = engine.addClip('t1', {
      name: 'Reverse', url: 'blob:r2', startTime: 20, duration: 4, offset: 0,
      type: 'video', effects: {} as never,
    } as never);
    engine.updateClip(revId, {
      effects: {
        ...(engine.tracks().flatMap((t) => t.clips).find((c) => c.id === revId)!.effects),
        reversed: true,
      },
    } as never);
    const reversed = engine.tracks().flatMap((t) => t.clips).find((c) => c.id === revId)!;
    expect(engine.resolveSourceTime(reversed, 0)).toBe(4);
    expect(engine.resolveSourceTime(reversed, 4)).toBe(0);

    // Multicam: two angles live at once, only the selected one plays.
    const cam1 = engine.addClip('t1', {
      name: 'Wide', url: 'blob:w', startTime: 40, duration: 5, offset: 0,
      type: 'video',
      effects: { multicamAngle: { groupId: 'g1', angle: 'CAM 1' } } as never,
    } as never);
    const cam2 = engine.addClip('t1', {
      name: 'Close', url: 'blob:c', startTime: 40, duration: 5, offset: 0,
      type: 'video',
      effects: { multicamAngle: { groupId: 'g1', angle: 'CAM 2' } } as never,
    } as never);
    expect(engine.getActiveClips(42).map((c) => c.id)).toEqual([cam1]);
    engine.setMulticamAngle('g1', cam2);
    expect(engine.getActiveClips(42).map((c) => c.id)).toEqual([cam2]);
  });

  it('round-trips keyframes through snapshot/restore and sanitizes bad records', () => {
    const engine = createEngine();
    const id = engine.addClip('t1', {
      name: 'Slide', url: 'blob:y', startTime: 0, duration: 3, offset: 0,
      type: 'video', effects: {} as never,
    } as never);
    engine.addClipKeyframe(id, { id: 'a', time: 0, property: 'positionX', value: -0.25, easing: 'ease-in-out' });

    const snapshot = engine.snapshot();
    const fresh = createEngine();
    fresh.restore(snapshot as never);
    const restored = fresh.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!;
    expect(restored.effects.keyframes).toHaveLength(1);
    expect(restored.effects.keyframes![0]).toMatchObject({ property: 'positionX', value: -0.25 });

    // A hand-edited record with an out-of-range value is clamped on restore.
    const bad = JSON.parse(JSON.stringify(snapshot));
    bad.tracks[0].clips[0].effects.keyframes = [
      { id: 'x', time: 0, property: 'scale', value: 99, easing: 'linear' },
      { id: 'y', time: 0, property: 'bogus', value: 1, easing: 'linear' },
    ];
    const fresh2 = createEngine();
    fresh2.restore(bad);
    const restored2 = fresh2.tracks().flatMap((t) => t.clips).find((c) => c.id === id)!;
    expect(restored2.effects.keyframes).toHaveLength(1);
    expect(restored2.effects.keyframes![0].value).toBe(4);
  });
});

describe('VideoEngineService section AI effects', () => {
  const createEngine = (): VideoEngineService => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        VideoEngineService,
        { provide: AudioEngineService, useValue: { tempo: () => 120 } },
      ],
    });
    return TestBed.inject(VideoEngineService);
  };

  it('gives a clip the look of the section it overlaps most', () => {
    const engine = createEngine();
    engine.addClip('t1', {
      name: 'Boundary take',
      url: 'blob:boundary',
      startTime: 8,
      duration: 8,
      offset: 0,
      type: 'video',
      effects: {
        upscale: false,
        bgRemoval: false,
        noiseReduction: false,
        brightness: 1,
        contrast: 1,
        filter: 'none',
        transition: 'cut',
        transitionDuration: 0.4,
        trimStart: 0,
        trimEnd: 0,
      },
    });
    const recipe = AI_VFX_PRESETS.find(
      (preset) => preset.id === 'neon-pulse'
    )!.recipe;

    const count = engine.applyAiVfxSectionPlan([
      { section: 'Verse', startTime: 0, endTime: 9, recipe, intensity: 0.4 },
      { section: 'Chorus', startTime: 9, endTime: 20, recipe, intensity: 0.9 },
    ]);

    expect(count).toBe(1);
    const settings = engine.tracks()[0].clips[0].effects.aiVfx;
    expect(settings?.enabled).toBe(true);
    expect(settings?.intensity).toBeCloseTo(0.9, 5);
    expect(settings?.recipe.name).toBe('Neon Pulse');
  });
});
