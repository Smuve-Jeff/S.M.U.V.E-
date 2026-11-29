import { TestBed } from '@angular/core/testing';
import { AudioEngineService } from './audio-engine.service';
import {
  AUDIO_BED_MEDIA_ID,
  CinemaProjectService,
} from './cinema-project.service';
import { LocalStorageService } from './local-storage.service';
import { LoggingService } from './logging.service';
import { VideoEngineService, VideoClip } from './video-engine.service';
import { AI_VFX_PRESETS } from './ai-vfx';

/** A playable still, so a clip has media that survives a reload. */
const STILL = 'data:image/jpeg;base64,AAAA';

const clip = (
  overrides: Partial<Omit<VideoClip, 'id' | 'trackId'>> = {}
): Omit<VideoClip, 'id' | 'trackId'> => ({
  name: 'Take 1',
  url: 'blob:take-1',
  startTime: 0,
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

describe('CinemaProjectService', () => {
  let stored: Map<string, any>;
  let mediaStored: Map<string, any>;
  let storage: {
    persistenceStatus: jest.Mock;
    saveItem: jest.Mock;
    getItem: jest.Mock;
    getAllItems: jest.Mock;
    getAllKeys: jest.Mock;
    deleteItem: jest.Mock;
  };

  const buildStorage = () => {
    stored = new Map<string, any>();
    mediaStored = new Map<string, any>();
    storage = {
      persistenceStatus: jest.fn(async () => 'ready'),
      saveItem: jest.fn(async (storeName: string, item: any) => {
        (storeName === 'cinema_media' ? mediaStored : stored).set(item.id, item);
      }),
      getItem: jest.fn(async (storeName: string, id: string) => {
        const source = storeName === 'cinema_media' ? mediaStored : stored;
        return source.has(id) ? source.get(id) : null;
      }),
      getAllItems: jest.fn(async (storeName: string) =>
        storeName === 'cinema_media'
          ? Array.from(mediaStored.values())
          : Array.from(stored.values())
      ),
      getAllKeys: jest.fn(async (storeName: string) =>
        Array.from(
          (storeName === 'cinema_media' ? mediaStored : stored).keys()
        )
      ),
      deleteItem: jest.fn(async (storeName: string, id: string) => {
        (storeName === 'cinema_media' ? mediaStored : stored).delete(id);
      }),
    };
    return storage;
  };

  const createHarness = () => {
    TestBed.configureTestingModule({
      providers: [
        CinemaProjectService,
        VideoEngineService,
        { provide: LocalStorageService, useValue: buildStorage() },
        { provide: LoggingService, useValue: { error: jest.fn(), warn: jest.fn() } },
        { provide: AudioEngineService, useValue: { tempo: () => 120 } },
      ],
    });

    const service = TestBed.inject(CinemaProjectService);
    const engine = TestBed.inject(VideoEngineService);
    return { service, engine, storage };
  };

  beforeEach(() => localStorage.clear());

  it('starts with nothing saved', async () => {
    const { service } = createHarness();

    await service.refresh();

    expect(service.projects()).toEqual([]);
    expect(service.hasProjects()).toBe(false);
    expect(service.activeProjectId()).toBeNull();
  });

  describe('recovery draft', () => {
    it('keeps one recovery copy and clears it on demand', async () => {
      const { service, engine, storage } = createHarness();
      engine.addClip('t1', clip({ url: STILL }));

      await service.saveDraft('Recovery Cut');
      const draft = await service.readDraft();

      expect(draft?.name).toBe('Recovery Cut');
      expect(
        draft?.snapshot.tracks.flatMap((track) => track.clips)
      ).toHaveLength(1);
      expect(storage.saveItem).toHaveBeenCalledWith(
        'cinema_drafts',
        expect.objectContaining({ id: 'image-video-lab' })
      );

      await service.clearDraft();
      expect(await service.readDraft()).toBeNull();
    });

    it('stores footage for a scratch draft and hands it back on recovery', async () => {
      const { service, engine } = createHarness();
      const mediaId = 'scratch-take';
      engine.addClip('t1', clip({ url: 'blob:scratch', mediaId }));
      const footage = new Blob(['scratch-bytes'], { type: 'video/webm' });

      await service.saveDraft('Crash Cut', new Map([[mediaId, footage]]));
      const draft = await service.readDraft();
      expect(draft).not.toBeNull();

      const media = await service.mediaForSnapshot(
        draft!.projectId,
        draft!.snapshot
      );

      expect(draft!.projectId).toBeNull();
      expect(media.get(mediaId)).toBe(footage);
      expect(mediaStored.get(`draft::${mediaId}`).blob).toBe(footage);

      await service.clearDraft();
      expect(mediaStored.has(`draft::${mediaId}`)).toBe(false);
    });

    it('forgets a draft older than a week', async () => {
      const { service } = createHarness();
      stored.set('image-video-lab', {
        id: 'image-video-lab',
        projectId: null,
        name: 'STALE',
        savedAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
        snapshot: { version: 3, tracks: [] },
      });

      expect(await service.readDraft()).toBeNull();
      expect(stored.has('image-video-lab')).toBe(false);
    });
  });

  describe('save', () => {
    it('creates a project and makes it the active one', async () => {
      const { service, engine } = createHarness();
      engine.addClip('t1', clip({ url: STILL }));
      engine.addMarker('Act 1', 3);

      const outcome = await service.save('Feature Cut');

      expect(outcome.ok).toBe(true);
      expect(outcome.message).toContain('FEATURE CUT');
      expect(service.activeProjectId()).toBe(outcome.id);
      expect(service.projects()).toHaveLength(1);
      expect(service.projects()[0]).toMatchObject({
        name: 'Feature Cut',
        clipCount: 1,
        markerCount: 1,
        needsMediaCount: 0,
      });
    });

    it('overwrites the open project instead of forking a copy', async () => {
      const { service, engine } = createHarness();
      const first = await service.save('Feature Cut');
      const createdAt = service.projects()[0].createdAt;

      engine.addClip('t1', clip({ url: STILL }));
      const second = await service.save('Feature Cut v2', first.id);

      expect(second.id).toBe(first.id);
      expect(service.projects()).toHaveLength(1);
      expect(service.projects()[0].name).toBe('Feature Cut v2');
      expect(service.projects()[0].clipCount).toBe(1);
      expect(service.projects()[0].createdAt).toBe(createdAt);
    });

    it('publishes the saved Music Video Maker bar choice in the project list', async () => {
      const { service, engine } = createHarness();
      engine.setProductionMode('music');
      engine.musicBarsPerPart.set(32);
      const saved = await service.save('Neon Cut');

      expect(service.projects()[0].musicBarsPerPart).toBe(32);

      // A record written before the summary field existed still has its choice
      // in the snapshot.
      const record = stored.get(saved.id!);
      delete record.musicBarsPerPart;
      await service.refresh();
      expect(service.projects()[0].musicBarsPerPart).toBe(32);

      // An older snapshot has no choice at all; the card reports the default.
      delete record.snapshot.musicBarsPerPart;
      await service.refresh();
      expect(service.projects()[0].musicBarsPerPart).toBe(16);
    });

    it('says up front how many clips will need re-ingesting', async () => {
      const { service, engine } = createHarness();
      engine.addClip('t1', clip({ url: 'blob:take-1' }));
      engine.addClip('t1', clip({ url: STILL }));

      const outcome = await service.save('Half Linked');

      expect(outcome.ok).toBe(true);
      expect(outcome.message).toContain('1 clip');
      expect(outcome.message).toContain('no footage attached');
      expect(service.projects()[0].needsMediaCount).toBe(1);
    });

    it('refuses to pretend when this host cannot store anything', async () => {
      const { service, engine, storage } = createHarness();
      storage.persistenceStatus.mockResolvedValue('unsupported');
      engine.addClip('t1', clip({ url: STILL }));

      const outcome = await service.save('Feature Cut');

      // A no-op write still resolves, so a silent "saved" would be a lie.
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toContain('cannot store projects');
      expect(service.storageAvailable()).toBe(false);
      expect(service.projects()).toEqual([]);
      expect(storage.saveItem).not.toHaveBeenCalled();
    });

    it('blames the other tab, not the browser, when storage is blocked', async () => {
      const { service, storage } = createHarness();
      storage.persistenceStatus.mockResolvedValue('blocked');

      const outcome = await service.save('Feature Cut');

      // A browser whose database is held by another tab is perfectly capable of
      // storing data; only one of these two messages leads to a fix.
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toContain('another open tab');
      expect(outcome.message).not.toContain('cannot store projects');
      expect(service.storageState()).toBe('blocked');
      // The persistent notice already says this; mirroring it into lastError
      // printed the identical sentence twice in the panel.
      expect(service.lastError()).toBeNull();
    });

    it('overwrites the stored record even when the list has gone stale', async () => {
      const { service, engine, storage } = createHarness();
      const saved = await service.save('Feature Cut');
      const createdAt = service.projects()[0].createdAt;

      // A refresh that failed empties the list while the record is still there.
      storage.getAllItems.mockRejectedValueOnce(new Error('read failed'));
      await service.refresh();
      expect(service.projects()).toEqual([]);
      expect(service.activeProjectId()).toBe(saved.id);

      engine.addClip('t1', clip({ url: STILL }));
      const outcome = await service.save('Feature Cut', saved.id);

      // The overwrite target comes from storage, so this stays an overwrite
      // rather than forking a duplicate and orphaning the original.
      expect(outcome.id).toBe(saved.id);
      expect(service.projects()).toHaveLength(1);
      expect(service.projects()[0].createdAt).toBe(createdAt);
      expect(service.projects()[0].clipCount).toBe(1);
    });

    it('reports a write the store rejected', async () => {
      const { service, storage } = createHarness();
      storage.saveItem.mockRejectedValue(new Error('quota'));

      const outcome = await service.save('Too Big');

      expect(outcome.ok).toBe(false);
      expect(outcome.message).toContain('could not be saved');
      expect(service.lastError()).not.toBeNull();
    });

    it('names a blank project rather than storing an empty title', async () => {
      const { service } = createHarness();

      await service.save('   ');

      expect(service.projects()[0].name).toBe('Untitled Cinema Project');
    });

    it('bounds the title so the list stays readable', async () => {
      const { service } = createHarness();

      await service.save('A'.repeat(200));

      expect(service.projects()[0].name).toHaveLength(60);
    });
  });

  describe('open', () => {
    it('restores the saved edit and reports the media that was lost', async () => {
      const { service, engine } = createHarness();
      engine.addClip('t1', clip({ url: 'blob:take-1' }));
      engine.addClip('t1', clip({ url: STILL }));
      engine.addMarker('Act 1', 3);
      const saved = await service.save('Feature Cut');

      // A later session: empty timeline, then reopen the project.
      engine.tracks.update((tracks) =>
        tracks.map((track) => ({ ...track, clips: [] }))
      );
      engine.markers.set([]);
      service.startNew();

      const outcome = await service.open(saved.id!);

      expect(outcome.ok).toBe(true);
      expect(outcome.report).toEqual({
        clips: 2,
        markers: 1,
        clipsMissingMedia: 1,
      });
      expect(outcome.message).toContain('still need footage');
      expect(engine.markers()).toHaveLength(1);
      expect(
        engine.tracks().find((track) => track.id === 't1')!.clips
      ).toHaveLength(2);
      expect(service.activeProjectId()).toBe(saved.id);
    });

    it('keeps the Music Video Maker bar choice with the project', async () => {
      const { service, engine } = createHarness();
      engine.setProductionMode('music');
      engine.musicBarsPerPart.set(32);
      const saved = await service.save('Neon Cut');

      expect(stored.get(saved.id!)?.snapshot.musicBarsPerPart).toBe(32);

      // A different choice in the open editor must not leak into the reopen.
      engine.musicBarsPerPart.set(4);
      const opened = await service.open(saved.id!);

      expect(opened.ok).toBe(true);
      expect(engine.musicBarsPerPart()).toBe(32);
    });

    it('stores the Director section plan and hands it back on open', async () => {
      const { service } = createHarness();
      const recipe = AI_VFX_PRESETS.find(
        (preset) => preset.id === 'neon-pulse'
      )!.recipe;
      const plan = {
        title: 'Saved FX',
        brief: 'neon performance',
        style: 'music-video' as const,
        origin: 'ai' as const,
        sections: [
          { section: 'Chorus', startTime: 0, endTime: 8, recipe, intensity: 0.9 },
        ],
      };

      const saved = await service.save('Scored Cut', null, new Map(), plan);
      const opened = await service.open(saved.id!);

      expect(opened.ok).toBe(true);
      expect(opened.sectionVfxPlan?.sections).toHaveLength(1);
      expect(opened.sectionVfxPlan?.sections[0].recipe.name).toBe('Neon Pulse');
      expect(opened.sectionVfxPlan?.sections[0].intensity).toBe(0.9);
      expect(opened.message).toContain('Section effects restored');
    });

    it('drops a saved section plan that no longer validates', async () => {
      const { service } = createHarness();
      const saved = await service.save('Bare Cut');
      const record = stored.get(saved.id!);
      record.snapshot.sectionVfxPlan = { style: 'cartoon', sections: [] };
      stored.set(saved.id!, record);

      const opened = await service.open(saved.id!);

      expect(opened.ok).toBe(true);
      expect(opened.sectionVfxPlan).toBeNull();
      expect(opened.message).not.toContain('Section effects restored');
    });

    it('stores the Director shot list and its brief for open', async () => {
      const { service } = createHarness();
      const saved = await service.save('Directed Cut', null, new Map(), null, {
        brief: 'A night drive',
        plan: {
          title: 'Night Drive',
          logline: 'A headlight-lit cut.',
          editorial: ['Open on the dashboard.'],
          origin: 'smuve',
          shots: [
            {
              index: 1,
              title: 'Dashboard',
              description: 'Wide',
              size: 'wide',
              bars: 4,
              startTime: 0,
              durationSeconds: 8,
              section: 'Feature',
            },
          ],
        },
      });

      const opened = await service.open(saved.id!);

      expect(opened.ok).toBe(true);
      expect(opened.directorShotPlan?.brief).toBe('A night drive');
      expect(opened.directorShotPlan?.plan.title).toBe('Night Drive');
      expect(opened.directorShotPlan?.plan.shots[0].title).toBe('Dashboard');
      expect(opened.message).toContain('Shot list restored');
    });

    it('drops a saved shot list that no longer validates', async () => {
      const { service } = createHarness();
      const saved = await service.save('Bare Cut');
      const record = stored.get(saved.id!);
      record.snapshot.directorShotPlan = {
        brief: 'Night drive',
        plan: { title: 'Night Drive', logline: '', shots: [] },
      } as any;
      stored.set(saved.id!, record);

      const opened = await service.open(saved.id!);

      expect(opened.ok).toBe(true);
      expect(opened.directorShotPlan).toBeNull();
      expect(opened.message).not.toContain('Shot list restored');
    });

    it('fails cleanly when the record is gone', async () => {
      const { service } = createHarness();

      const outcome = await service.open('cinema-missing');

      expect(outcome.ok).toBe(false);
      expect(outcome.message).toContain('no longer in storage');
      expect(service.lastError()).not.toBeNull();
    });

    it('refuses a record written by a different format version', async () => {
      const { service, engine } = createHarness();
      const saved = await service.save('Feature Cut');
      const record = stored.get(saved.id!);
      record.snapshot.version = 99;
      stored.set(saved.id!, record);

      const outcome = await service.open(saved.id!);

      // Reading a future shape as if it were this one would drop whatever it
      // carried, silently.
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toContain('different version');
      expect(engine.markers()).toEqual([]);
    });
  });

  describe('audio bed persistence', () => {
    it('stores the bed with the project and hands it back on open', async () => {
      const { service, engine } = createHarness();
      const bed = new Blob(['bed-bytes'], { type: 'audio/mpeg' });
      // The engine only knows the bed's name and mix; the service owns the
      // bytes, so the snapshot is stubbed to describe one.
      jest.spyOn(engine, 'audioBedMeta').mockReturnValue({
        name: 'score.mp3',
        volume: 0.55,
        loop: false,
      });

      const saved = await service.save(
        'Bedded Cut',
        null,
        new Map([[AUDIO_BED_MEDIA_ID, bed]])
      );

      expect(saved.ok).toBe(true);
      expect(mediaStored.get(`${saved.id}::${AUDIO_BED_MEDIA_ID}`).blob).toBe(bed);

      const opened = await service.open(saved.id!);

      expect(opened.audioBed).toEqual({ blob: bed, name: 'score.mp3' });
      // A bed is not a clip: it must not be counted as restored footage.
      expect(opened.media?.has(AUDIO_BED_MEDIA_ID)).toBe(false);
      expect(opened.message).toContain('Audio bed restored');
    });

    it('says the bed needs re-attaching when its bytes are gone', async () => {
      const { service, engine } = createHarness();
      jest.spyOn(engine, 'audioBedMeta').mockReturnValue({
        name: 'score.mp3',
        volume: 0.55,
        loop: true,
      });
      const saved = await service.save('Bedded Cut', null, new Map());
      mediaStored.clear();

      const opened = await service.open(saved.id!);

      expect(opened.ok).toBe(true);
      expect(opened.audioBed).toBeNull();
      expect(opened.message).toContain('needs re-attaching');
    });
  });

  describe('media persistence', () => {
    it('stores referenced footage and rehydrates it when reopening', async () => {
      const { service, engine } = createHarness();
      const mediaId = 'take-1';
      engine.addClip('t1', clip({ url: 'blob:take-1', mediaId }));
      const footage = new Blob(['frame-data'], { type: 'video/webm' });

      const saved = await service.save('Stored Take', null, new Map([[mediaId, footage]]));
      expect(saved.ok).toBe(true);
      expect(mediaStored.get(`${saved.id}::${mediaId}`).blob).toBe(footage);

      const opened = await service.open(saved.id!);

      expect(opened.ok).toBe(true);
      expect(opened.media?.get(mediaId)).toBe(footage);
      expect(opened.report?.clipsMissingMedia).toBe(0);
    });

    it('hands a recovery draft the footage stored for its project', async () => {
      const { service, engine } = createHarness();
      const mediaId = 'draft-take';
      engine.addClip('t1', clip({ url: 'blob:take-1', mediaId }));
      const footage = new Blob(['draft-bytes'], { type: 'video/webm' });
      const saved = await service.save(
        'Draft Source',
        null,
        new Map([[mediaId, footage]])
      );

      const media = await service.mediaForSnapshot(
        saved.id,
        engine.snapshot()
      );

      expect(media.get(mediaId)).toBe(footage);
      // A scratch draft has no project library to read from.
      expect(await service.mediaForSnapshot(null, engine.snapshot())).toEqual(
        new Map()
      );
    });

    it('prunes footage that is no longer referenced by the saved cut', async () => {
      const { service, engine } = createHarness();
      const mediaId = 'keep-me';
      engine.addClip('t1', clip({ url: 'blob:take-1', mediaId }));
      const saved = await service.save(
        'Prunable Cut',
        null,
        new Map([[mediaId, new Blob(['take'])]])
      );
      expect(mediaStored).toHaveProperty('size', 1);

      engine.removeClip(engine.tracks()[0].clips[0].id);
      await service.save('Prunable Cut', saved.id, new Map());

      expect(mediaStored.size).toBe(0);
    });
  });

  describe('resuming the last project', () => {
    it('remembers the project that was open after a save', async () => {
      const { service } = createHarness();
      const saved = await service.save('Feature Cut');
      expect(service.hasResumableProject()).toBe(true);

      await expect(service.takeResumableProjectId()).resolves.toBe(saved.id);

      expect(service.hasResumableProject()).toBe(false);
    });

    it('keeps a cancelled auto-resume target available for a manual retry', async () => {
      const { service } = createHarness();
      const saved = await service.save('Feature Cut');

      await expect(service.takeResumableProjectId()).resolves.toBe(saved.id);
      expect(service.pendingResumeProject()?.id).toBe(saved.id);

      // The automatic path is one-shot, but the manual retry was not consumed.
      await expect(service.takeResumableProjectId()).resolves.toBeNull();
      expect(service.pendingResumeProject()?.name).toBe('Feature Cut');

      await service.open(saved.id!);
      expect(service.pendingResumeProject()).toBeNull();
    });

    it('forgets a pending retry when that project is removed', async () => {
      const { service } = createHarness();
      const saved = await service.save('Feature Cut');
      await service.takeResumableProjectId();

      await service.remove(saved.id!);

      expect(service.pendingResumeProject()).toBeNull();
    });

    it('only offers a resume once per document', async () => {
      const { service } = createHarness();
      await service.save('Feature Cut');

      await service.takeResumableProjectId();

      await expect(service.takeResumableProjectId()).resolves.toBeNull();
    });

    it('remembers the project most recently opened, not the last saved', async () => {
      const { service } = createHarness();
      const first = await service.save('First Cut');
      service.startNew();
      await service.save('Second Cut');

      await service.open(first.id!);

      await expect(service.takeResumableProjectId()).resolves.toBe(first.id);
    });

    it('forgets the pointer when a new project is started', async () => {
      const { service } = createHarness();
      await service.save('Feature Cut');

      service.startNew();

      await expect(service.takeResumableProjectId()).resolves.toBeNull();
    });

    it('forgets a deleted active project', async () => {
      const { service } = createHarness();
      const saved = await service.save('Feature Cut');

      await service.remove(saved.id!);

      await expect(service.takeResumableProjectId()).resolves.toBeNull();
    });
  });

  describe('remove and startNew', () => {
    it('deletes the project and clears the active pointer', async () => {
      const { service } = createHarness();
      const saved = await service.save('Feature Cut');

      const removed = await service.remove(saved.id!);

      expect(removed).toBe(true);
      expect(service.projects()).toEqual([]);
      expect(service.activeProjectId()).toBeNull();
    });

    it('reports a delete the store rejected', async () => {
      const { service, storage } = createHarness();
      const saved = await service.save('Feature Cut');
      storage.deleteItem.mockRejectedValue(new Error('locked'));

      const removed = await service.remove(saved.id!);

      expect(removed).toBe(false);
      expect(service.lastError()).toContain('could not be deleted');
    });

    it('detaches without touching the timeline', async () => {
      const { service, engine } = createHarness();
      engine.addClip('t1', clip({ url: STILL }));
      await service.save('Feature Cut');

      service.startNew();

      // "New project" is a save-as-new, never a destructive reset.
      expect(service.activeProjectId()).toBeNull();
      expect(
        engine.tracks().find((track) => track.id === 't1')!.clips
      ).toHaveLength(1);
      expect(service.projects()).toHaveLength(1);
    });
  });

  it('lists the most recently touched project first', async () => {
    const { service, engine } = createHarness();
    // A controlled clock: two saves inside the same millisecond would tie, and a
    // stable sort would then pass this without the re-save doing anything.
    let clock = 1_000;
    const nowSpy = jest
      .spyOn(Date, 'now')
      .mockImplementation(() => (clock += 1_000));

    try {
      const older = await service.save('Older');
      // Saving again would overwrite the open project, so a second project needs
      // a detach first — the "save" / "save as new" split the UI exposes.
      service.startNew();
      await service.save('Newer');

      expect(service.projects().map((project) => project.name)).toEqual([
        'Newer',
        'Older',
      ]);

      // Re-saving an older project is what should bring it back to the top.
      engine.addMarker('touched', 1);
      await service.save('Older', older.id);

      expect(service.projects().map((project) => project.name)).toEqual([
        'Older',
        'Newer',
      ]);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
