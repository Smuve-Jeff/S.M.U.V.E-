import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MusicManagerService } from './music-manager.service';
import { AudioEngineService } from './audio-engine.service';
import { ProjectService } from './project.service';
import { HistoryService } from './history.service';
import { PluginStoreService } from './plugin-store.service';
import { InstrumentsService } from './instruments.service';
import { StemSeparationService } from './stem-separation.service';
import { StudioRecordingEngineService } from '../studio/studio-recording-engine.service';
import { LoggingService } from './logging.service';
import { TakeManagerService } from './take-manager.service';
import { AutomationService } from '../studio/automation.service';
import { IdeasGeneratorService } from './ideas-generator.service';
import { StudioDeviceProfileService } from './studio-device-profile.service';
import { stepTiming } from '../studio/timing/ppq';
import { OfflineBounceService } from '../studio/offline-bounce.service';
import { createWavSampleStreamer } from './sample-streamer.service';
import { makeWavBlob } from '../testing/mocks/wav-fixture';

describe('MusicManagerService clip glue workflows', () => {
  let service: MusicManagerService;
  let history: HistoryService;

  const engineMock = {
    tempo: signal(120),
    visualStep: signal(0),
    setSongLengthSteps: jest.fn(),
    triggerAttack: jest.fn(),
    setBaseFaderGain: jest.fn(),
    updateTrack: jest.fn(),
    stop: jest.fn(),
    onScheduleStep: undefined as any,
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MusicManagerService,
        HistoryService,
        { provide: AudioEngineService, useValue: engineMock },
        { provide: ProjectService, useValue: { currentProject: signal(null) } },
        { provide: PluginStoreService, useValue: { preload: jest.fn() } },
        { provide: InstrumentsService, useValue: { getPresets: () => [] } },
        { provide: StemSeparationService, useValue: {} },
        { provide: StudioRecordingEngineService, useValue: {} },
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        {
          provide: TakeManagerService,
          useValue: { getCompNotesForStepNow: () => [] },
        },
      ],
    });

    service = TestBed.inject(MusicManagerService);
    history = TestBed.inject(HistoryService);
    service.tracks.set([
      {
        id: 'track-1',
        name: 'Lead',
        type: 'midi',
        instrumentId: 'grand-piano',
        muted: false,
        soloed: false,
        volume: 0.8,
        gain: 0.8,
        pan: 0,
        clips: [],
        notes: [],
        steps: new Array(64).fill(false),
        fxSlots: [],
        sendA: 0,
        sendB: 0,
        effects: [],
        patternSlots: [],
        activePatternSlotId: null,
      } as any,
    ]);
  });

  describe('split clip continuity', () => {
    it('advances the right audio half on a normal split', () => {
      const base = service.tracks()[0];
      service.tracks.set([
        {
          ...base,
          type: 'audio',
          clips: [
            {
              id: 'audio-split',
              name: 'Guitar',
              start: 0,
              length: 8,
              type: 'audio',
              offset: 1.5,
            },
          ],
        },
      ] as any);

      service.splitClip('track-1', 'audio-split', 4);

      const [left, right] = service.tracks()[0].clips as any[];
      expect(left).toMatchObject({
        id: 'audio-split',
        start: 0,
        length: 4,
        offset: 1.5,
      });
      expect(right).toMatchObject({ start: 4, length: 4 });
      expect(right.id).toMatch(/_b$/);
      // 4 bars at 120 BPM = 8 s into the source.
      expect(right.offset).toBeCloseTo(9.5, 6);

      history.undo();
      expect(service.tracks()[0].clips).toHaveLength(1);
      expect(service.tracks()[0].clips[0].offset).toBe(1.5);
    });

    it('advances a streamed clip origin on a normal split', () => {
      const base = service.tracks()[0];
      service.tracks.set([
        {
          ...base,
          type: 'audio',
          clips: [
            {
              id: 'stream-split',
              name: 'Long Guitar',
              start: 2,
              length: 6,
              type: 'audio',
              clipStreamer: {},
              clipOriginSeconds: 2,
              clipLengthSeconds: 20,
            },
          ],
        },
      ] as any);

      service.splitClip('track-1', 'stream-split', 5);

      const [, right] = service.tracks()[0].clips as any[];
      expect(right).toMatchObject({ start: 5, length: 3 });
      expect(right.clipOriginSeconds).toBeCloseTo(8, 6);
      expect(right.clipLengthSeconds).toBeCloseTo(14, 6);
    });
  });

  describe('insert time range editing', () => {
    it('shifts later clips across tracks, splits a crossing clip and undoes in one step', () => {
      const base = service.tracks()[0];
      service.tracks.set([
        {
          ...base,
          clips: [
            { id: 'clip-a', name: 'Pad', start: 0, length: 8, type: 'midi' },
            { id: 'clip-b', name: 'Lead', start: 8, length: 4, type: 'midi' },
          ],
        },
        {
          ...base,
          id: 'track-2',
          name: 'Bass',
          clips: [
            { id: 'clip-c', name: 'Root', start: 2, length: 2, type: 'midi' },
            { id: 'clip-d', name: 'Bass', start: 6, length: 2, type: 'midi' },
          ],
        },
      ] as any);
      const before = JSON.parse(JSON.stringify(service.tracks()));

      const changed = service.insertTimeRange(4, 4);

      expect(changed).toBe(3);
      const [lead, bass] = service.tracks() as any[];
      expect(lead.clips.map((c: any) => [c.id, c.start, c.length])).toEqual([
        ['clip-a', 0, 4],
        ['clip-a_ins', 8, 4],
        ['clip-b', 12, 4],
      ]);
      expect(bass.clips.map((c: any) => [c.id, c.start, c.length])).toEqual([
        ['clip-c', 2, 2],
        ['clip-d', 10, 2],
      ]);

      history.undo();
      expect(JSON.parse(JSON.stringify(service.tracks()))).toEqual(before);
      history.redo();
      expect(service.tracks()[0].clips[1].start).toBe(8);
    });

    it('continues a split audio clip from its source position instead of repeating it', () => {
      const base = service.tracks()[0];
      service.tracks.set([
        {
          ...base,
          type: 'audio',
          clips: [
            {
              id: 'audio-1',
              name: 'Vocal',
              start: 0,
              length: 8,
              type: 'audio',
              offset: 1.5,
            },
          ],
        },
      ] as any);

      const changed = service.insertTimeRange(4, 4);

      expect(changed).toBe(1);
      const [left, right] = service.tracks()[0].clips as any[];
      expect(left).toMatchObject({
        id: 'audio-1',
        start: 0,
        length: 4,
        offset: 1.5,
      });
      // 4 bars at 120 BPM = 8 s, so the right half resumes 8 s into the source.
      expect(right).toMatchObject({ id: 'audio-1_ins', start: 8, length: 4 });
      expect(right.offset).toBeCloseTo(9.5, 6);
      expect(right.type).toBe('audio');
    });

    it('advances the source origin on a split streamed audio clip', () => {
      const base = service.tracks()[0];
      service.tracks.set([
        {
          ...base,
          type: 'audio',
          clips: [
            {
              id: 'stream-1',
              name: 'Long Vocal',
              start: 2,
              length: 6,
              type: 'audio',
              clipStreamer: {},
              clipOriginSeconds: 2,
              clipLengthSeconds: 20,
            },
          ],
        },
      ] as any);

      service.insertTimeRange(5, 3);

      const [left, right] = service.tracks()[0].clips as any[];
      expect(left).toMatchObject({
        id: 'stream-1',
        start: 2,
        length: 3,
        clipOriginSeconds: 2,
        clipLengthSeconds: 20,
      });
      // 3 bars at 120 BPM = 6 s into the streamed source.
      expect(right).toMatchObject({ id: 'stream-1_ins', start: 8, length: 3 });
      expect(right.clipOriginSeconds).toBeCloseTo(8, 6);
      expect(right.clipLengthSeconds).toBeCloseTo(14, 6);
    });

    it('ignores an empty or negative insert width', () => {
      const base = service.tracks()[0];
      service.tracks.set([
        {
          ...base,
          clips: [{ id: 'clip-a', name: 'Pad', start: 4, length: 4, type: 'midi' }],
        },
      ] as any);

      expect(service.insertTimeRange(4, 0)).toBe(0);
      expect(service.insertTimeRange(4, -2)).toBe(0);
      expect(service.tracks()[0].clips[0].start).toBe(4);
    });
  });

  it('turns every starter drum lane into playable kick, snare and hat notes', () => {
    const recipes = new IdeasGeneratorService().recipes;
    for (const recipe of recipes) {
      service.applyGeneratedRecipe(recipe);
      const source = recipe.tracks.find((track) => track.drum)!;
      const track = service.tracks().find((candidate) => candidate.type === 'drum')!;
      expect(track.id).toBe(MusicManagerService.DRUM_TRACK_ID);
      expect(track.instrumentId).toBe('trap-kit-elite');
      for (const [midi, steps] of [[36, source.drum!.kick], [38, source.drum!.snare], [42, source.drum!.hat]] as const) {
        expect(track.notes.filter((note) => note.midi === midi).map((note) => note.step)).toEqual(steps);
      }
      const first = track.notes[0];
      engineMock.triggerAttack.mockClear();
      service.playStep(first.step, 1, 0.25);
      expect(engineMock.triggerAttack.mock.calls.some((call) => call[0] === track.id)).toBe(true);
      const rendered = service.arrangementNotes(track);
      expect(rendered).toHaveLength(track.notes.length);
      rendered.forEach((note) => {
        expect(note.microOffset ?? 0).toBe(note.step % 2 ? source.drum!.swing ?? 0 : 0);
      });
    }
  });

  it('passes per-pad drum params into sequenced hits', () => {
    const track = service.tracks()[0];
    service.tracks.set([
      {
        ...track,
        id: 'kit',
        type: 'drum',
        instrumentId: 'trap-808-elite',
        synthParams: { type: 'sine', cutoff: 12000, decay: 0.2 },
        notes: [
          {
            id: 'pad-hit',
            midi: 36,
            step: 0,
            length: 1,
            velocity: 0.8,
            params: {
              decay: 0.7,
              cutoff: 800,
              resonance: 2.5,
              saturation: 0.6,
              pan: -0.4,
            },
          },
        ],
      },
    ] as any);

    engineMock.triggerAttack.mockClear();
    service.playStep(0, 1, 0.25);

    const call = engineMock.triggerAttack.mock.calls.find(
      (entry) => entry[0] === 'kit',
    )!;
    expect(call[6]).toBeCloseTo(-0.4, 5);
    expect(call[9]).toMatchObject({
      decay: 0.7,
      cutoff: 800,
      resonance: 2.5,
      saturation: 0.6,
    });
  });

  it('plays layered instrument timbres with layer transpose and gain', () => {
    const track = service.tracks()[0];
    service.tracks.set([
      {
        ...track,
        instrumentId: 'analog-warmth',
        synthParams: { type: 'sawtooth', oscillator: 'sawtooth' },
        notes: [{ id: 'layer-note', midi: 60, step: 0, length: 4, velocity: 0.8 }],
      },
    ]);

    const layer = service.addInstrumentLayer('track-1', 'glass-pad');
    expect(layer).not.toBeNull();
    service.updateInstrumentLayer('track-1', layer!.id, { transpose: 12, gain: 0.5 });

    engineMock.triggerAttack.mockClear();
    service.playStep(0, 1, 0.25);

    const calls = engineMock.triggerAttack.mock.calls.filter((call) => call[0] === 'track-1');
    expect(calls).toHaveLength(2);
    expect(calls[0][1]).toBeCloseTo(261.63, 1);
    expect(calls[1][1]).toBeCloseTo(523.25, 1);
    expect(calls[0][3]).toBeCloseTo(0.8, 5);
    expect(calls[1][3]).toBeCloseTo(0.4, 5);

    history.undo();
    expect(service.tracks()[0].instrumentLayers?.[0].transpose).toBe(0);
    history.undo();
    expect(service.tracks()[0].instrumentLayers).toEqual([]);
  });

  it('mutes and removes a layer, and enforces the layer limit', () => {
    const layer = service.addInstrumentLayer('track-1', 'glass-pad')!;
    service.updateInstrumentLayer('track-1', layer.id, { enabled: false });
    expect(service.tracks()[0].instrumentLayers?.[0].enabled).toBe(false);

    service.addInstrumentLayer('track-1', 'deep-bass');
    service.addInstrumentLayer('track-1', 'saw-lead');
    service.addInstrumentLayer('track-1', 'sub-commander');
    expect(service.tracks()[0].instrumentLayers).toHaveLength(4);
    expect(service.addInstrumentLayer('track-1', 'trap-kit-elite')).toBeNull();

    expect(service.removeInstrumentLayer('track-1', layer.id)).toBe(true);
    expect(service.tracks()[0].instrumentLayers).toHaveLength(3);
  });

  it('passes the sampled CC curve into live note playback', () => {
    const automation = TestBed.inject(AutomationService);
    const track = service.tracks()[0];
    track.notes = [{ id: 'cc-note', midi: 60, step: 0, length: 4, velocity: 0.8 }];
    service.tracks.set([...service.tracks()]);
    const lane = automation.addLane(track.id, 'cc_cutoff', { min: 0, max: 127 });
    automation.addPoint(lane.id, 0, 0);
    automation.addPoint(lane.id, 4, 127);

    engineMock.triggerAttack.mockClear();
    service.playStep(0, 1, 0.25);

    const call = engineMock.triggerAttack.mock.calls.find((entry) => entry[0] === track.id)!;
    const params = call[9];
    expect(params.midiCc.length).toBeGreaterThan(1);
    expect(params.midiCc[0].cutoff).toBeCloseTo(20, 5);
  });

  it('keeps live pan on the channel panner, separate from stereo width', () => {
    const track = service.tracks()[0];
    service.tracks.set([
      {
        ...track,
        pan: -0.2,
        stereoWidth: 0.6,
        notes: [{ id: 'pan-note', midi: 60, step: 0, length: 1, velocity: 0.8 }],
        clips: [
          {
            id: 'pan-midi-clip',
            name: 'Notes',
            start: 0,
            length: 1,
            type: 'midi',
          },
          {
            id: 'pan-clip',
            name: 'Audio',
            start: 0,
            length: 1,
            type: 'audio',
            audioData: { duration: 1, sampleRate: 48000, numberOfChannels: 1 },
          } as any,
        ],
      },
    ]);
    const engine = (service as any).engine;
    const triggerSampler = jest.fn();
    engine.triggerSampler = triggerSampler;
    engine.calculatePlaybackRate = jest.fn(() => 1);
    engineMock.triggerAttack.mockClear();

    service.playStep(0, 1, 0.25);

    const noteCall = engineMock.triggerAttack.mock.calls.find(
      (call) => call[0] === track.id,
    )!;
    // Track pan is not baked into the voice or clip before the width stage.
    expect(noteCall[6]).toBe(0);
    expect(triggerSampler).toHaveBeenCalled();
    expect(triggerSampler.mock.calls[0][4]).toBe(0);
    expect(engineMock.updateTrack).toHaveBeenCalledWith(track.id, {
      stereoWidth: 0.6,
    });
    expect(engineMock.updateTrack).toHaveBeenCalledWith(track.id, {
      pan: -0.2,
    });
  });

  it('applies per-note aftertouch as a pressure offset on the voice', () => {
    const track = service.tracks()[0];
    track.notes = [
      { id: 'touch-note', midi: 60, step: 0, length: 4, velocity: 0.8, aftertouch: 0.8 },
    ];
    service.tracks.set([...service.tracks()]);

    engineMock.triggerAttack.mockClear();
    service.playStep(0, 1, 0.25);

    const call = engineMock.triggerAttack.mock.calls.find((entry) => entry[0] === track.id)!;
    const params = call[9];
    expect(params.midiCc[0].expression).toBeCloseTo(0.9, 5);
  });

  it('preserves simultaneous drum hits and recipe swing independently from 808 bass', () => {
    service.applyGeneratedRecipe({
      id: 'test', name: 'Test', glyph: '', bpm: 100, vibe: '', progression: [],
      tracks: [
        { name: 'Bass', instrumentId: 'trap-808-elite', notes: [{ midi: 36, step: 0, length: 1, velocity: 1 }] },
        { name: 'Drums', instrumentId: 'trap-808-elite', notes: [], drum: { kick: [1], snare: [1], hat: [1], swing: 0.3 } },
      ],
    });
    const [bass, drums] = service.tracks();
    expect(bass).toMatchObject({ type: 'midi', instrumentId: 'trap-808-elite' });
    expect(drums.notes.map((note) => note.midi)).toEqual([36, 38, 42]);
    expect(drums.drumSwing).toBe(0.3);
    expect(service.arrangementNotes(drums).every((note) => note.microOffset === 0.3)).toBe(true);
    history.undo();
    expect(service.tracks()[0].id).toBe('track-1');
    history.redo();
    expect(service.tracks()[1].notes).toHaveLength(3);
  });

  it('applies channel swing to live and rendered drum notes without moving another track', () => {
    const base = service.tracks()[0];
    service.tracks.set([
      { ...base, id: 'kit', type: 'drum', drumSwing: 0.5, notes: [{ id: 'hit', midi: 36, step: 1, length: 1, velocity: 0.8, microOffset: 0.1 }] },
      { ...base, id: 'bass', notes: [{ id: 'bass-note', midi: 48, step: 1, length: 1, velocity: 0.8 }] },
    ]);
    engineMock.triggerAttack.mockClear();
    service.playStep(1, 1, 0.25);
    const drumCall = engineMock.triggerAttack.mock.calls.find((call) => call[0] === 'kit')!;
    const bassCall = engineMock.triggerAttack.mock.calls.find((call) => call[0] === 'bass')!;
    expect(drumCall[2]).toBeCloseTo(1.15);
    expect(bassCall[2]).toBe(1);
    expect(service.arrangementNotes(service.tracks()[0])[0].microOffset).toBeCloseTo(0.6);
    expect(service.tracks()[0].notes[0].microOffset).toBe(0.1);
  });

  it('applies per-lane swing to MIDI channels without moving another lane', () => {
    const base = service.tracks()[0];
    service.tracks.set([
      {
        ...base,
        id: 'keys',
        type: 'midi' as const,
        drumSwing: 0.25,
        notes: [
          { id: 'odd', midi: 60, step: 1, length: 1, velocity: 0.8 },
          { id: 'even', midi: 64, step: 2, length: 1, velocity: 0.8 },
        ],
      },
      {
        ...base,
        id: 'plain',
        type: 'midi' as const,
        notes: [{ id: 'plain-note', midi: 60, step: 1, length: 1, velocity: 0.8 }],
      },
    ] as any);
    engineMock.triggerAttack.mockClear();
    service.playStep(1, 1, 0.25);
    const keysCall = engineMock.triggerAttack.mock.calls.find((call) => call[0] === 'keys')!;
    const plainCall = engineMock.triggerAttack.mock.calls.find((call) => call[0] === 'plain')!;
    expect(keysCall[2]).toBeCloseTo(1.0625, 5);
    expect(plainCall[2]).toBe(1);

    const rendered = service.arrangementNotes(service.tracks()[0]);
    expect(rendered.find((n) => n.id === 'odd')?.microOffset).toBeCloseTo(0.25, 5);
    expect(rendered.find((n) => n.id === 'even')?.microOffset).toBeUndefined();
    expect(service.arrangementNotes(service.tracks()[1])[0].microOffset).toBeUndefined();
  });

  it('applies per-lane pattern length to MIDI channels in live and rendered playback', () => {
    const base = service.tracks()[0];
    const track = {
      ...base,
      id: 'keys',
      type: 'midi' as const,
      drumPatternLength: 5,
      notes: [
        { id: 'hit', midi: 60, step: 0, length: 1, velocity: 0.8 },
        { id: 'hidden', midi: 64, step: 5, length: 1, velocity: 0.8 },
      ],
    } as any;
    service.tracks.set([track]);
    expect(service.drumPatternSpan(track)).toBe(5);
    expect(service.arrangementNotes(track, 13).map((n) => n.step)).toEqual([0, 5, 10]);

    engineMock.triggerAttack.mockClear();
    for (let raw = 0; raw < 11; raw++) service.playStep(raw, raw, 0.25, raw);
    expect(engineMock.triggerAttack.mock.calls.map((call) => call[2])).toEqual([0, 5, 10]);
  });

  it('sets velocity for every note on a step as one undoable edit', () => {
    const base = service.tracks()[0];
    service.tracks.set([{
      ...base,
      notes: [
        { id: 'n1', midi: 60, step: 2, length: 1, velocity: 0.8 },
        { id: 'n2', midi: 64, step: 2.5, length: 1, velocity: 0.7 },
        { id: 'n3', midi: 67, step: 3, length: 1, velocity: 0.8 },
      ],
    } as any]);

    expect(service.setStepVelocity('track-1', 2, 0.4)).toBe(true);
    expect(service.tracks()[0].notes.map((n) => n.velocity)).toEqual([0.4, 0.4, 0.8]);
    expect(service.setStepVelocity('track-1', 9, 0.5)).toBe(false);

    history.undo();
    expect(service.tracks()[0].notes.map((n) => n.velocity)).toEqual([0.8, 0.7, 0.8]);
    history.redo();
    expect(service.tracks()[0].notes.map((n) => n.velocity)).toEqual([0.4, 0.4, 0.8]);
  });

  it('schedules swung drum ratchets evenly with one probability decision', () => {
    const base = service.tracks()[0];
    service.tracks.set([{ ...base, id: 'kit', type: 'drum', drumSwing: 0.5,
      notes: [{ id: 'hit', midi: 36, step: 1, length: 1, velocity: 0.8, probability: 0.75, params: { ratchet: 4 } }],
    }]);
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      engineMock.triggerAttack.mockClear();
      service.playStep(1, 1, 0.25);
      expect(random).toHaveBeenCalledTimes(1);
      expect(engineMock.triggerAttack.mock.calls.map((call) => call[2])).toEqual([1.125, 1.1875, 1.25, 1.3125]);
      expect(engineMock.triggerAttack.mock.calls.every((call) => call[4] === 0.0625)).toBe(true);
      random.mockReturnValue(0.9);
      engineMock.triggerAttack.mockClear();
      service.playStep(1, 1, 0.25);
      expect(engineMock.triggerAttack).not.toHaveBeenCalled();
    } finally { random.mockRestore(); }
  });

  it('retriggers imported and preset drum samples', () => {
    const base = service.tracks()[0];
    const sampler = jest.fn();
    (service as any).engine.triggerSampler = sampler;
    const sample = { duration: 1 } as AudioBuffer;
    service.stemAudioCache.set('kick', sample);
    service.tracks.set([{ ...base, id: 'kit', type: 'drum', notes: [
      { id: 'hit', midi: 36, step: 0, length: 1, velocity: 0.8, params: { ratchet: 3, sampleRefId: 'kick' } },
    ] }]);
    service.playStep(0, 1, 0.3);
    expect(sampler.mock.calls.map((call) => call[2])).toEqual([1, 1.1, 1.2]);
    service.stemAudioCache.delete('kick');
    const instruments = (service as any).instruments;
    instruments.isSamplePreset = jest.fn(() => true);
    instruments.getPresetSample = jest.fn(() => ({ buffer: sample, rate: 1, oneShot: true, release: 0.05 }));
    service.tracks.update((tracks) => tracks.map((track) => ({ ...track, notes: [{ ...track.notes[0], params: { ratchet: 2 } }] })));
    sampler.mockClear();
    service.playStep(0, 1, 0.3);
    expect(sampler.mock.calls.map((call) => call[2])).toEqual([1, 1.15]);
  });

  it('keeps swing relative to the pattern when clips start on an odd step', () => {
    const base = service.tracks()[0];
    const track = { ...base, type: 'drum' as const, drumSwing: 0.5,
      notes: [{ id: 'hit', midi: 36, step: 1, length: 1, velocity: 0.8 }],
      clips: [{ id: 'clip', start: 1 / 16, length: 1, type: 'midi' as const }],
    } as any;
    expect(service.arrangementNotes(track)[0]).toMatchObject({ step: 2, microOffset: 0.5 });
  });

  it('retimes live clip windows through meter changes', () => {
    const engine = engineMock as any;
    const boundaries = [0, 16, 32, 44, 56];
    engine.stepAtBar = (bar: number) => {
      const whole = Math.min(boundaries.length - 1, Math.floor(bar));
      const fraction = Math.max(0, bar - whole);
      const next = boundaries[Math.min(boundaries.length - 1, whole + 1)];
      return Math.round(boundaries[whole] + (next - boundaries[whole]) * fraction);
    };
    engine.stepsForBars = (start: number, bars: number) =>
      engine.stepAtBar(start + bars) - engine.stepAtBar(start);

    try {
      const base = service.tracks()[0];
      const track = {
        ...base,
        type: 'drum' as const,
        drumPatternLength: 16,
        notes: [{ id: 'hit', midi: 36, step: 8, length: 1, velocity: 0.8 }],
        clips: [{ id: 'clip', start: 2, length: 2, type: 'midi' as const }],
      } as any;

      // Bar 2 starts at step 32 and the following 3/4 bars are 12 steps each,
      // so the two-bar clip ends at 56 instead of the fixed 64-step window.
      expect(service.arrangementNotes(track).map((note) => note.step)).toEqual([40]);
      expect(service.drumStepAt(track, 31)).toBeNull();
      expect(service.drumStepAt(track, 32)).toBe(0);
      expect(service.drumStepAt(track, 55)).not.toBeNull();
      expect(service.drumStepAt(track, 56)).toBeNull();
    } finally {
      delete engine.stepAtBar;
      delete engine.stepsForBars;
    }
  });

  it('runs independent drum cycles across the transport wrap and preserves hidden hits', () => {
    const base = service.tracks()[0];
    const note = (id: string, step: number) => ({ id, midi: 36, step, length: 1, velocity: 0.8 });
    service.tracks.set([
      { ...base, id: 'five', type: 'drum', drumPatternLength: 5, notes: [note('a', 0), note('hidden', 5)] },
      { ...base, id: 'seven', type: 'drum', drumPatternLength: 7, notes: [note('b', 0)] },
      { ...base, id: 'melody', notes: [note('c', 0)] },
    ]);
    engineMock.triggerAttack.mockClear();
    for (let raw = 0; raw <= 70; raw++) service.playStep(raw % 64, raw, 0.25, raw);
    const calls = engineMock.triggerAttack.mock.calls;
    expect(calls.filter((c) => c[0] === 'five').map((c) => c[2])).toEqual(Array.from({ length: 15 }, (_, i) => i * 5));
    expect(calls.filter((c) => c[0] === 'seven').map((c) => c[2])).toEqual(Array.from({ length: 11 }, (_, i) => i * 7));
    expect(calls.filter((c) => c[0] === 'melody').map((c) => c[2])).toEqual([0, 64]);
    expect(service.tracks()[0].notes).toHaveLength(2);
    expect(service.drumStepAt(service.tracks()[0], 1, 65)).toBe(0);
  });

  it('expands cycles within clip-relative windows and the requested no-clip render duration', () => {
    const base = service.tracks()[0];
    const note = { id: 'n', midi: 36, step: 1, length: 1, velocity: 0.8 };
    const hidden = { ...note, id: 'hidden', step: 7 };
    const track = { ...base, type: 'drum' as const, drumPatternLength: 5, drumSwing: 0.5, notes: [note, hidden] };
    expect(service.arrangementNotes(track, 13).map((n) => n.step)).toEqual([1, 6, 11]);
    expect(service.arrangementNotes(track, 13).every((n) => n.microOffset === 0.5)).toBe(true);
    const clipped = { ...track, clips: [{ id: 'c', type: 'midi' as const, start: 1 / 16, length: 1 }] } as any;
    expect(service.arrangementNotes(clipped).map((n) => n.step)).toEqual([2, 7, 12]);
    expect(service.drumStepAt(clipped, 0)).toBeNull();
    expect(service.drumStepAt(clipped, 7)).toBe(1);
    engineMock.triggerAttack.mockClear();
    service.tracks.set([clipped]);
    for (let step = 0; step < 18; step++) service.playStep(step, step, 0.25);
    expect(engineMock.triggerAttack.mock.calls.map((c) => c[2])).toEqual([2.125, 7.125, 12.125]);
    expect(service.arrangementNotes({ ...track, drumPatternLength: undefined }, 13).map((n) => n.step)).toEqual([1, 7]);
  });

  it('keeps a full-loop drum clip in phase across the pattern transport wrap', () => {
    const track = { ...service.tracks()[0], type: 'drum' as const, drumPatternLength: 5,
      notes: [{ id: 'x', midi: 36, step: 0, length: 1, velocity: 1 }],
      clips: [{ id: 'clip', type: 'midi' as const, start: 0, length: 4 }],
    } as any;
    service.tracks.set([track]);
    engineMock.triggerAttack.mockClear();
    for (let raw = 60; raw <= 70; raw++) service.playStep(raw % 64, raw, 0.25, raw);
    expect(engineMock.triggerAttack.mock.calls.map((call) => call[2])).toEqual([60, 65, 70]);
    expect(service.drumStepAt(track, 1, 65)).toBe(0);
  });

  it('persists and undoes channel cycle length without changing notes', () => {
    const track = { ...service.tracks()[0], type: 'drum' as const, notes: [{ id: 'x', midi: 36, step: 20, length: 1, velocity: 1 }] };
    service.tracks.set([track]);
    service.applyTrackPatch(track.id, { drumPatternLength: 7 });
    const snapshot = JSON.parse(JSON.stringify(service.tracks()));
    expect(snapshot[0].drumPatternLength).toBe(7);
    history.undo();
    expect(service.tracks()[0].drumPatternLength).toBeUndefined();
    history.redo();
    expect(service.tracks()[0].notes[0].step).toBe(20);
    expect(service.tracks()[0].drumPatternLength).toBe(7);
  });

  it('stores, undoes and applies per-clip loop length inside a longer clip or scene', () => {
    const base = service.tracks()[0];
    const track = {
      ...base,
      type: 'midi' as const,
      activePatternSlotId: 'slot-a',
      patternSlots: [{
        id: 'slot-a',
        name: 'Short Loop',
        activeVersionId: 'v1',
        versions: [],
      }],
      notes: [{ id: 'hit', midi: 60, step: 0, length: 1, velocity: 0.8 }],
      clips: [{ id: 'clip', start: 0, length: 2, type: 'midi' as const, patternSlotId: 'slot-a' }],
    } as any;
    service.tracks.set([track]);
    expect(service.setPatternSlotLoopBars(track.id, 'slot-a', 1)).toBe(true);
    expect(service.tracks()[0].patternSlots![0].loopBars).toBe(1);
    expect(service.arrangementNotes(service.tracks()[0]).map((n) => n.step)).toEqual([0, 16]);

    engineMock.triggerAttack.mockClear();
    for (let step = 0; step < 32; step++) service.playStep(step, step, 0.25);
    expect(engineMock.triggerAttack.mock.calls.map((call) => call[2])).toEqual([0, 16]);

    history.undo();
    expect(service.tracks()[0].patternSlots![0].loopBars).toBeNull();
    service.setPatternSlotLoopBars(track.id, 'slot-a', 1);
    expect(service.setPatternSlotLoopBars(track.id, 'slot-a', null)).toBe(true);
    expect(service.patternSlotLoopBars(service.tracks()[0], 'slot-a')).toBeNull();
  });

  it('loops a scene pattern by its slot length while scene playback follows it', () => {
    const base = service.tracks()[0];
    service.tracks.set([{
      ...base,
      type: 'midi' as const,
      activePatternSlotId: 'slot-a',
      patternSlots: [{
        id: 'slot-a',
        name: 'One Bar',
        activeVersionId: 'v1',
        versions: [],
        loopBars: 1,
      }],
      notes: [{ id: 'hit', midi: 60, step: 0, length: 1, velocity: 0.8 }],
    } as any]);
    service.scenePlaybackActive.set(true);
    engineMock.triggerAttack.mockClear();
    for (const raw of [0, 16]) service.playStep(raw, raw, 0.25, raw);
    expect(engineMock.triggerAttack.mock.calls.map((call) => call[2])).toEqual([0, 16]);
  });

  it('keeps the Session grid launch boundary and resets it for a new project', () => {
    expect(service.launchQuantize()).toBe('none');
    expect(service.setLaunchQuantize('4bar')).toBe('4bar');
    expect(service.launchQuantize()).toBe('4bar');
    // Anything outside the grid options is the immediate default.
    expect(service.setLaunchQuantize('bogus' as any)).toBe('none');

    service.setLaunchQuantize('2bar');
    service.newProject(true);
    expect(service.launchQuantize()).toBe('none');
  });

  it('stores per-scene tempo overrides by scene identity and applies them on launch and stop', () => {
    const base = service.tracks()[0];
    service.tracks.set([
      {
        ...base,
        type: 'midi' as const,
        activePatternSlotId: 'slot-a',
        patternSlots: [
          { id: 'slot-a', name: 'Verse', activeVersionId: 'v1', versions: [] },
          {
            id: 'slot-b',
            name: 'Chorus',
            activeVersionId: 'v2',
            versions: [{ id: 'v2', name: 'v2', steps: [true], notes: [] }],
          },
        ],
        notes: [{ id: 'hit', midi: 60, step: 0, length: 1, velocity: 0.8 }],
      } as any,
    ]);
    engineMock.tempo.set(120);
    service.sceneBaseTempo.set(120);

    expect(service.setSceneTempoOverride(0, 140)).toBe(140);
    expect(service.sceneTempoOverride(0)).toBe(140);
    expect(service.launchSceneColumn(0)).toBe(1);
    expect(engineMock.tempo()).toBe(140);

    // A scene without an override returns to the song tempo.
    expect(service.launchSceneColumn(1)).toBe(1);
    expect(engineMock.tempo()).toBe(120);

    // A manual song tempo change becomes the new base on a non-overridden scene.
    engineMock.tempo.set(110);
    expect(service.launchSceneColumn(0)).toBe(1);
    expect(engineMock.tempo()).toBe(140);
    expect(service.launchSceneColumn(1)).toBe(1);
    expect(engineMock.tempo()).toBe(110);

    // Stopping a scene with an override restores song tempo.
    service.launchSceneColumn(0);
    expect(engineMock.tempo()).toBe(140);
    service.stopScenePlayback();
    expect(engineMock.tempo()).toBe(110);

    // Editing the active scene's override applies at once.
    service.launchSceneColumn(0);
    expect(service.setSceneTempoOverride(0, 150)).toBe(150);
    expect(engineMock.tempo()).toBe(150);
    expect(service.setSceneTempoOverride(0, null)).toBeNull();
    expect(engineMock.tempo()).toBe(110);

    expect(
      service.setSceneTempoOverrides({ 'slot-a': 132, missing: 999 }),
    ).toEqual({ 'slot-a': 132 });
  });

  it('stores, duplicates and applies per-clip launch modes including one-shot trigger', () => {
    const base = service.tracks()[0];
    service.tracks.set([
      {
        ...base,
        type: 'midi' as const,
        activePatternSlotId: 'slot-a',
        patternSlots: [
          {
            id: 'slot-a',
            name: 'Hit',
            activeVersionId: 'v1',
            versions: [],
            loopBars: 1,
          },
        ],
        notes: [{ id: 'hit', midi: 60, step: 0, length: 1, velocity: 0.8 }],
      } as any,
    ]);

    expect(service.patternSlotLaunchMode(service.tracks()[0], 'slot-a')).toBe(
      'repeat',
    );
    expect(service.setPatternSlotLaunchMode('track-1', 'slot-a', 'trigger')).toBe(
      true,
    );
    expect(service.tracks()[0].patternSlots?.[0].launchMode).toBe('trigger');
    history.undo();
    expect(service.tracks()[0].patternSlots?.[0].launchMode).toBeNull();
    history.redo();
    expect(service.tracks()[0].patternSlots?.[0].launchMode).toBe('trigger');

    service.setPatternSlotLaunchQuantize('track-1', 'slot-a', '2bar');
    const copyId = service.duplicatePatternSlot('track-1', 'slot-a');
    expect(copyId).toBeTruthy();
    const copy = service.tracks()[0].patternSlots?.find((slot) => slot.id === copyId);
    expect(copy?.launchMode).toBe('trigger');
    expect(copy?.launchQuantize).toBe('2bar');

    // trigger plays one pattern cycle (16 steps) then stops the channel.
    service.scenePlaybackActive.set(false);
    service.activeSceneColumn.set(null);
    expect(service.launchClipPattern('track-1', 'slot-a')).toBe(true);
    engineMock.triggerAttack.mockClear();
    for (let step = 0; step < 17; step++) service.playStep(step, step, 0.25);
    expect(engineMock.triggerAttack).toHaveBeenCalledTimes(1);
    expect(service.isClipLaunchStopped('track-1', 'slot-a')).toBe(true);

    // A new trigger launch clears the stop and fires again.
    expect(service.launchClipPattern('track-1', 'slot-a')).toBe(true);
    service.playStep(16, 16, 0.25);
    expect(engineMock.triggerAttack).toHaveBeenCalledTimes(2);

    expect(service.setPatternSlotLaunchMode('track-1', 'slot-a', 'toggle')).toBe(
      true,
    );
    expect(service.patternSlotLaunchMode(service.tracks()[0], 'slot-a')).toBe(
      'toggle',
    );
    expect(service.stopClipPattern('track-1', 'slot-a')).toBe(true);
    expect(service.isClipLaunchStopped('track-1', 'slot-a')).toBe(true);
    expect(service.launchClipPattern('track-1', 'slot-a')).toBe(true);
    expect(service.isClipLaunchStopped('track-1', 'slot-a')).toBe(false);
  });

  it('stores per-cell launch quantization on the pattern slot and undoes it', () => {
    service.tracks.update((list) =>
      list.map((track) => ({
        ...track,
        patternSlots: [
          {
            id: 'slot-a',
            name: 'Verse',
            activeVersionId: 'v1',
            versions: [],
          },
        ],
      })),
    );

    expect(service.setPatternSlotLaunchQuantize('track-1', 'slot-a', '2bar')).toBe(
      true,
    );
    expect(service.tracks()[0].patternSlots?.[0].launchQuantize).toBe('2bar');

    history.undo();
    expect(service.tracks()[0].patternSlots?.[0].launchQuantize).toBeNull();

    expect(
      service.setPatternSlotLaunchQuantize('missing', 'slot-a', '1bar'),
    ).toBe(false);
  });

  it('keeps solo-safe channels audible under another channel solo', () => {
    const base = {
      type: 'midi',
      instrumentId: 'grand-piano',
      muted: false,
      soloed: false,
      volume: 0.8,
      gain: 0.8,
      pan: 0,
      clips: [],
      steps: new Array(64).fill(false),
      fxSlots: [],
      sendA: 0,
      sendB: 0,
      effects: [],
      patternSlots: [],
      activePatternSlotId: null,
      notes: [{ midi: 60, step: 0, length: 1, velocity: 1 }],
    };
    service.tracks.set([
      { ...base, id: 'soloed', name: 'Soloed', soloed: true },
      { ...base, id: 'safe', name: 'Guide', soloSafe: true },
      { ...base, id: 'quiet', name: 'Quiet' },
    ] as any);

    engineMock.triggerAttack.mockClear();
    engineMock.setBaseFaderGain.mockClear();
    service.playStep(0, 0, 0.25);

    const channels = engineMock.setBaseFaderGain.mock.calls.map((call) => call[0]);
    expect(channels).toEqual(expect.arrayContaining(['soloed', 'safe']));
    expect(channels).not.toContain('quiet');
    expect(engineMock.triggerAttack).toHaveBeenCalledTimes(2);
  });

  it('keeps a group bus and its members audible when the bus is soloed', () => {
    const base = {
      type: 'midi',
      instrumentId: 'grand-piano',
      muted: false,
      soloed: false,
      volume: 0.8,
      gain: 0.8,
      pan: 0,
      clips: [],
      steps: new Array(64).fill(false),
      fxSlots: [],
      sendA: 0,
      sendB: 0,
      effects: [],
      patternSlots: [],
      activePatternSlotId: null,
      notes: [{ midi: 60, step: 0, length: 1, velocity: 1 }],
    };
    service.tracks.set([
      { ...base, id: 'kick', name: 'Kick', busId: 'drum-bus' },
      { ...base, id: 'snare', name: 'Snare', busId: 'drum-bus' },
      { ...base, id: 'bass', name: 'Bass' },
      { ...base, id: 'drum-bus', name: 'Drum Bus', type: 'bus', soloed: true, notes: [] },
    ] as any);

    engineMock.triggerAttack.mockClear();
    engineMock.setBaseFaderGain.mockClear();
    service.playStep(0, 0, 0.25);

    const channels = engineMock.triggerAttack.mock.calls.map((call) => call[0]);
    expect(channels).toEqual(expect.arrayContaining(['kick', 'snare']));
    expect(channels).not.toContain('bass');
    expect(engineMock.triggerAttack).toHaveBeenCalledTimes(2);
    expect(
      engineMock.setBaseFaderGain.mock.calls.map((call) => call[0]),
    ).toEqual(expect.arrayContaining(['kick', 'snare']));
  });

  const soloChannel = (
    id: string,
    name: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    id,
    name,
    type: 'midi',
    instrumentId: 'grand-piano',
    muted: false,
    soloed: false,
    volume: 0.8,
    gain: 0.8,
    pan: 0,
    clips: [],
    steps: new Array(64).fill(false),
    fxSlots: [],
    sendA: 0,
    sendB: 0,
    effects: [],
    patternSlots: [],
    activePatternSlotId: null,
    notes: [],
    ...overrides,
  });

  it('cuts non-soloed channels at the engine fader and restores them when solo clears', () => {
    service.tracks.set([
      soloChannel('lead', 'Lead'),
      soloChannel('pad', 'Pad', { soloSafe: true }),
      soloChannel('bass', 'Bass'),
    ] as any);
    engineMock.updateTrack.mockClear();

    service.toggleSolo('lead');
    expect(engineMock.updateTrack).toHaveBeenCalledTimes(1);
    expect(engineMock.updateTrack).toHaveBeenCalledWith('bass', { muted: true });
    expect(engineMock.updateTrack).not.toHaveBeenCalledWith('pad', { muted: true });

    engineMock.updateTrack.mockClear();
    service.toggleSolo('lead');
    expect(engineMock.updateTrack).toHaveBeenCalledTimes(1);
    expect(engineMock.updateTrack).toHaveBeenCalledWith('bass', { muted: false });
  });

  it('keeps members of a soloed bus open during solo isolation', () => {
    service.tracks.set([
      soloChannel('kick', 'Kick', { busId: 'drum-bus' }),
      soloChannel('snare', 'Snare', { busId: 'drum-bus' }),
      soloChannel('bass', 'Bass'),
      soloChannel('drum-bus', 'Drum Bus', { type: 'bus' }),
    ] as any);
    engineMock.updateTrack.mockClear();

    service.toggleSolo('drum-bus');
    expect(engineMock.updateTrack).toHaveBeenCalledWith('bass', { muted: true });
    expect(engineMock.updateTrack).not.toHaveBeenCalledWith('kick', { muted: true });
    expect(engineMock.updateTrack).not.toHaveBeenCalledWith('snare', { muted: true });
  });

  it('turns solo isolation off without turning off note gating', () => {
    service.setSoloInPlace(false);
    service.tracks.set([
      soloChannel('lead', 'Lead'),
      soloChannel('bass', 'Bass'),
    ] as any);
    engineMock.updateTrack.mockClear();

    service.toggleSolo('lead');
    expect(engineMock.updateTrack).not.toHaveBeenCalled();
  });

  it('restores isolated channels when the mode is switched off and cuts them again when switched on', () => {
    service.tracks.set([
      soloChannel('lead', 'Lead'),
      soloChannel('bass', 'Bass'),
    ] as any);
    service.toggleSolo('lead');
    expect(engineMock.updateTrack).toHaveBeenCalledWith('bass', { muted: true });

    engineMock.updateTrack.mockClear();
    service.setSoloInPlace(false);
    expect(engineMock.updateTrack).toHaveBeenCalledWith('bass', { muted: false });

    engineMock.updateTrack.mockClear();
    service.setSoloInPlace(true);
    expect(engineMock.updateTrack).toHaveBeenCalledWith('bass', { muted: true });
  });

  it('keeps a manually muted channel muted when solo clears', () => {
    service.tracks.set([
      soloChannel('lead', 'Lead'),
      soloChannel('bass', 'Bass'),
    ] as any);
    service.toggleSolo('lead');
    service.toggleMute('bass');
    engineMock.updateTrack.mockClear();

    service.toggleSolo('lead');
    expect(engineMock.updateTrack).not.toHaveBeenCalled();
    expect(service.tracks().find((track) => track.id === 'bass')?.muted).toBe(true);
  });

  it('mute wins over solo-safe and the flag is undoable', () => {
    service.tracks.update((tracks) =>
      tracks.map((track) => ({ ...track, soloSafe: false }))
    );
    service.toggleSoloSafe('track-1');
    expect(service.tracks()[0].soloSafe).toBe(true);
    history.undo();
    expect(service.tracks()[0].soloSafe).toBe(false);

    const base = {
      type: 'midi',
      instrumentId: 'grand-piano',
      muted: true,
      soloed: false,
      soloSafe: true,
      volume: 0.8,
      gain: 0.8,
      pan: 0,
      clips: [],
      steps: new Array(64).fill(false),
      fxSlots: [],
      sendA: 0,
      sendB: 0,
      effects: [],
      patternSlots: [],
      activePatternSlotId: null,
      notes: [{ midi: 60, step: 0, length: 1, velocity: 1 }],
    };
    service.tracks.set([
      { ...base, id: 'muted-safe', name: 'Muted safe' },
      { ...base, id: 'soloed', name: 'Soloed', muted: false, soloed: true },
    ] as any);
    engineMock.setBaseFaderGain.mockClear();
    service.playStep(0, 0, 0.25);
    expect(
      engineMock.setBaseFaderGain.mock.calls.map((call) => call[0]),
    ).not.toContain('muted-safe');
  });

  it('glues touching clips into one merged clip span', () => {
    service.tracks.update((tracks) =>
      tracks.map((track) =>
        track.id === 'track-1'
          ? {
              ...track,
              clips: [
                {
                  id: 'clip-1',
                  name: 'Lead Part A',
                  start: 0,
                  length: 4,
                  type: 'midi',
                },
                {
                  id: 'clip-2',
                  name: 'Lead Part B',
                  start: 4,
                  length: 2,
                  type: 'midi',
                },
              ],
            }
          : track
      )
    );

    const mergedId = service.glueClips('track-1', ['clip-1', 'clip-2']);
    const clips = service.tracks()[0].clips;

    expect(mergedId).toBeTruthy();
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({
      id: mergedId,
      start: 0,
      length: 6,
      type: 'midi',
      name: 'Lead Consolidated',
    });
  });

  it('rejects glue when clips have a gap between them', () => {
    service.tracks.update((tracks) =>
      tracks.map((track) =>
        track.id === 'track-1'
          ? {
              ...track,
              clips: [
                {
                  id: 'clip-1',
                  name: 'Lead A',
                  start: 0,
                  length: 2,
                  type: 'midi',
                },
                {
                  id: 'clip-2',
                  name: 'Lead B',
                  start: 3,
                  length: 2,
                  type: 'midi',
                },
              ],
            }
          : track
      )
    );

    const result = service.glueClips('track-1', ['clip-1', 'clip-2']);

    expect(result).toBeNull();
    expect(service.tracks()[0].clips).toHaveLength(2);
  });

  it('supports undo and redo for glued clips', () => {
    service.tracks.update((tracks) =>
      tracks.map((track) =>
        track.id === 'track-1'
          ? {
              ...track,
              clips: [
                {
                  id: 'clip-1',
                  name: 'Lead',
                  start: 0,
                  length: 4,
                  type: 'midi',
                },
                {
                  id: 'clip-2',
                  name: 'Lead',
                  start: 4,
                  length: 4,
                  type: 'midi',
                },
              ],
            }
          : track
      )
    );

    const mergedId = service.glueClips('track-1', ['clip-1', 'clip-2']);
    expect(service.tracks()[0].clips).toHaveLength(1);

    history.undo();
    expect(service.tracks()[0].clips.map((clip) => clip.id)).toEqual([
      'clip-1',
      'clip-2',
    ]);

    history.redo();
    expect(service.tracks()[0].clips.map((clip) => clip.id)).toEqual([
      mergedId,
    ]);
  });

  it('makes wholesale note replacement undoable (comp, sections, MIDI import)', () => {
    service.replaceTrackNotes(
      'track-1',
      [{ id: 'n1', midi: 60, step: 0, length: 1, velocity: 0.8 }],
      'Apply Comp'
    );

    expect(service.tracks()[0].notes).toHaveLength(1);
    expect(history.getUndoDescription()).toContain('Apply Comp');

    history.undo();
    expect(service.tracks()[0].notes).toHaveLength(0);

    history.redo();
    expect(service.tracks()[0].notes.map((n) => n.id)).toEqual(['n1']);
  });

  it('does not reset the patch or add history when selecting the current instrument', () => {
    const patch = { type: 'triangle', cutoff: 1234 };
    service.tracks.update((tracks) => tracks.map((track) => ({ ...track, synthParams: patch })));
    service.replaceTrackNotes('track-1', [
      { id: 'n1', midi: 60, step: 0, length: 1, velocity: 0.8 },
    ], 'Edit Notes');
    history.undo();
    expect(history.canRedo()).toBe(true);

    service.setInstrument('track-1', 'grand-piano');
    service.setInstrument('track-1', 'grand-piano');

    expect(service.tracks()[0].synthParams).toBe(patch);
    expect(history.undoCount()).toBe(0);
    expect(history.canRedo()).toBe(true);
    history.redo();
    expect(service.tracks()[0].notes.map((note) => note.id)).toEqual(['n1']);
  });

  it('keeps real instrument changes undoable and restores the edited patch', () => {
    const oldPatch = { type: 'triangle', cutoff: 1234 };
    service.tracks.update((tracks) => tracks.map((track) => ({ ...track, synthParams: oldPatch })));
    jest.spyOn(TestBed.inject(InstrumentsService), 'getPresets').mockReturnValue([
      { id: 'lead', name: 'Lead', type: 'synth', category: 'lead', tags: [],
        synth: { type: 'sawtooth', attack: 0.1, decay: 0.2, sustain: 0.5, release: 0.3, cutoff: 800, q: 1 } },
    ]);

    service.setInstrument('track-1', 'lead');
    expect(history.undoCount()).toBe(1);
    expect(service.tracks()[0].instrumentId).toBe('lead');
    expect(service.tracks()[0].synthParams.cutoff).toBe(800);
    history.undo();
    expect(service.tracks()[0].instrumentId).toBe('grand-piano');
    expect(service.tracks()[0].synthParams).toEqual(oldPatch);
    history.redo();
    expect(service.tracks()[0].instrumentId).toBe('lead');
  });

  it('ignores note replacement for an unknown track', () => {
    service.replaceTrackNotes('nope', [
      { id: 'n1', midi: 60, step: 0, length: 1, velocity: 0.8 },
    ]);

    expect(service.tracks()[0].notes).toHaveLength(0);
    expect(history.getUndoDescription()).toBeNull();
  });
});

describe('MusicManagerService pattern slots (channel rack / performance grid)', () => {
  let service: MusicManagerService;
  let history: HistoryService;

  const engineMock = {
    tempo: signal(120),
    visualStep: signal(0),
    setSongLengthSteps: jest.fn(),
    triggerAttack: jest.fn(),
    setBaseFaderGain: jest.fn(),
    updateTrack: jest.fn(),
    onScheduleStep: undefined as any,
  };

  const makeTrack = (overrides: any = {}) => ({
    id: 'track-1',
    name: 'Lead',
    type: 'midi',
    instrumentId: 'grand-piano',
    muted: false,
    soloed: false,
    volume: 0.8,
    gain: 0.8,
    pan: 0,
    clips: [],
    notes: [],
    steps: new Array(64).fill(false),
    fxSlots: [],
    sendA: 0,
    sendB: 0,
    effects: [],
    patternSlots: [],
    activePatternSlotId: null,
    ...overrides,
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MusicManagerService,
        HistoryService,
        { provide: AudioEngineService, useValue: engineMock },
        { provide: ProjectService, useValue: { currentProject: signal(null) } },
        { provide: PluginStoreService, useValue: { preload: jest.fn() } },
        { provide: InstrumentsService, useValue: { getPresets: () => [] } },
        { provide: StemSeparationService, useValue: {} },
        { provide: StudioRecordingEngineService, useValue: {} },
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        {
          provide: TakeManagerService,
          useValue: { getCompNotesForStepNow: () => [] },
        },
      ],
    });
    service = TestBed.inject(MusicManagerService);
    history = TestBed.inject(HistoryService);
    service.tracks.set([makeTrack()]);
  });

  it('preloads arrangement patterns and schedules preset samples instead of oscillators', async () => {
    const buffer = { duration: 2 } as AudioBuffer;
    const instruments = TestBed.inject(InstrumentsService);
    Object.assign(instruments, {
      isSamplePreset: jest.fn(() => true),
      loadPresetSample: jest.fn(async () => undefined),
      getPresetSample: jest.fn(() => ({ buffer, rate: 2, oneShot: false, release: 0.05 })),
    });
    Object.assign(engineMock, { triggerSampler: jest.fn() });
    engineMock.triggerAttack.mockClear();
    service.tracks.set([makeTrack({
      instrumentId: 'grand-piano',
      notes: [{ id: 'n1', midi: 72, step: 0, length: 2, velocity: 0.7 }],
      clips: [{ id: 'c', type: 'midi', start: 1, length: 4 }],
    })]);
    await (engineMock as any).onPreparePlayback();
    expect((instruments as any).loadPresetSample).toHaveBeenCalledWith('grand-piano', 72, 0.7);
    expect(service.arrangementNotes(service.tracks()[0])[0].step).toBe(16);
    service.playStep(16, 3, 0.25);
    expect((engineMock as any).triggerSampler).toHaveBeenCalledWith(
      'track-1', buffer, 3, 0.7, 0, 0.55, 2, 0, 0.05, 0, 0, 48000, 2, true, 0, [],
      null, null, 0,
    );
    expect(engineMock.triggerAttack).not.toHaveBeenCalled();
  });

  it('captures the current pattern into a fixed scene slot and activates it', () => {
    service.tracks.set([
      makeTrack({
        notes: [{ id: 'n1', midi: 60, step: 0, length: 1, velocity: 0.8 }],
        steps: (() => {
          const s = new Array(64).fill(false);
          s[0] = true;
          return s;
        })(),
      }),
    ]);

    service.capturePatternSlot('track-1', 'slot-3', 'Scene 4');

    const track = service.tracks()[0];
    const slot = track.patternSlots?.find((s) => s.id === 'slot-3');
    expect(slot?.name).toBe('Scene 4');
    expect(slot?.versions[slot.versions.length - 1].notes).toEqual([
      { id: 'n1', midi: 60, step: 0, length: 1, velocity: 0.8 },
    ]);
    expect(slot?.versions[slot.versions.length - 1].steps[0]).toBe(true);
    expect(track.activePatternSlotId).toBe('slot-3');
  });

  it('applies and undoes a batched track patch as one edit', () => {
    service.tracks.set([makeTrack({ fxSlots: [] })]);

    expect(
      service.applyTrackPatch(
        'track-1',
        {
          fxSlots: [
            { id: 'fx-ai', type: 'EQ', params: { high: 3 }, enabled: true },
          ],
        },
        'AI Mix · Lead',
      ),
    ).toBe(true);
    expect(service.tracks()[0].fxSlots?.[0].id).toBe('fx-ai');

    service.history.undo();

    expect(service.tracks()[0].fxSlots ?? []).toEqual([]);
    expect(service.applyTrackPatch('nope', { fxSlots: [] })).toBe(false);
  });

  it('keeps a batch patch from bumping active pan and width lanes', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([makeTrack({ pan: 0, stereoWidth: 0, gain: 0.8 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();
    const panLane = automation.addLane('track-1', 'pan', {
      min: -1,
      max: 1,
    });
    automation.addPoint(panLane.id, 0, -1);
    const widthLane = automation.addLane('track-1', 'stereoWidth', {
      min: -1,
      max: 1,
    });
    automation.addPoint(widthLane.id, 0, 1);

    service.applyTrackPatch('track-1', {
      pan: 0.5,
      stereoWidth: -0.5,
      gain: 0.7,
    });

    expect(service.tracks()[0].pan).toBe(0.5);
    expect(service.tracks()[0].stereoWidth).toBe(-0.5);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { gain: 0.7 });
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      pan: 0.5,
      stereoWidth: -0.5,
      gain: 0.7,
    });

    history.undo();
    expect(service.tracks()[0].pan).toBe(0);
    expect(service.tracks()[0].stereoWidth).toBe(0);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      pan: 0,
      stereoWidth: 0,
      gain: 0.8,
    });
  });

  it('keeps a batch patch from bumping active send lanes', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set(
      [makeTrack({ sendA: 0.1, sendB: 0.2, muted: false })],
    );
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();
    const sendALane = automation.addLane('track-1', 'sendA', {
      min: 0,
      max: 1,
    });
    automation.addPoint(sendALane.id, 0, 0.8);
    const sendBLane = automation.addLane('track-1', 'sendB', {
      min: 0,
      max: 1,
    });
    automation.addPoint(sendBLane.id, 0, 0.7);

    service.applyTrackPatch('track-1', {
      sendA: 0.5,
      sendB: 0.6,
      muted: true,
    });

    expect(service.tracks()[0].sendA).toBe(0.5);
    expect(service.tracks()[0].sendB).toBe(0.6);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { muted: true });
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      sendA: 0.5,
      sendB: 0.6,
      muted: true,
    });
  });

  it('keeps a batch patch from bumping an active volume lane', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([makeTrack({ gain: 0.8, volume: 0.8 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();
    const lane = automation.addLane('track-1', 'volume', {
      min: 0,
      max: 1.5,
    });
    automation.addPoint(lane.id, 0, 0.4);

    service.applyTrackPatch('track-1', {
      gain: 0.2,
      volume: 0.2,
      muted: true,
    });

    expect(service.tracks()[0].gain).toBe(0.2);
    expect(service.tracks()[0].muted).toBe(true);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { muted: true });
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      gain: 0.2,
      volume: 0.2,
      muted: true,
    });

    history.undo();
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      gain: 0.8,
      volume: 0.8,
    });
  });

  it('patches an optional field the track never had, and undoes it', () => {
    service.tracks.set([makeTrack()]);
    expect(service.tracks()[0].eqData).toBeUndefined();

    // AI Mix's EQ advice patches eqData onto tracks that ship without one.
    // Undo capture clones each patched key, so an absent key must survive the
    // round trip instead of throwing "undefined is not valid JSON".
    expect(
      service.applyTrackPatch('track-1', {
        eqData: { low: 0, mid: 0, high: 3 },
      }),
    ).toBe(true);
    expect(service.tracks()[0].eqData).toEqual({ low: 0, mid: 0, high: 3 });

    service.history.undo();

    expect(service.tracks()[0].eqData).toBeUndefined();
  });

  it('records aux-send moves while automation write is armed', () => {
    const automation = TestBed.inject(AutomationService);
    const capture = jest.spyOn(automation, 'captureWrite');

    service.updateSend('track-1', 'A', 0.45);
    expect(capture).toHaveBeenCalledWith('track-1', 'sendA', 0.45);
    expect(service.tracks()[0].sendA).toBeCloseTo(0.45, 6);

    service.updateSend('track-1', 'B', 0.2);
    expect(capture).toHaveBeenCalledWith('track-1', 'sendB', 0.2);
    expect(service.tracks()[0].sendB).toBeCloseTo(0.2, 6);

    service.updateSend('track-1', 'C', 0.35);
    expect(capture).toHaveBeenCalledWith('track-1', 'sendC', 0.35);
    expect(service.tracks()[0].sendC).toBeCloseTo(0.35, 6);

    service.updateSend('track-1', 'D', 0.15);
    expect(capture).toHaveBeenCalledWith('track-1', 'sendD', 0.15);
    expect(service.tracks()[0].sendD).toBeCloseTo(0.15, 6);

    service.updateSend('track-1', 'I', 0.65);
    expect(capture).toHaveBeenCalledWith('track-1', 'sendI', 0.65);
    expect(service.tracks()[0].auxSends?.I).toBeCloseTo(0.65, 6);

    capture.mockRestore();
  });

  it('starts with no 64-bar loop floor so the song follows its structure', () => {
    expect(service.activeLoopBars()).toBe(0);
    expect(service.songStructureEnd()).toBe(24);
    service.structure.set([
      { id: 'short', name: 'Short', start: 0, length: 6 },
    ]);
    expect(service.songStructureEnd()).toBe(6);
  });

  it('launches a captured scene by restoring its notes and steps', () => {
    service.tracks.set([
      makeTrack({
        notes: [{ id: 'n1', midi: 64, step: 4, length: 1, velocity: 0.8 }],
      }),
    ]);
    service.capturePatternSlot('track-1', 'slot-1', 'Scene 2');

    // Move on to different content.
    service.tracks.update((ts) =>
      ts.map((t) => ({
        ...t,
        notes: [{ id: 'n2', midi: 72, step: 8, length: 1, velocity: 0.8 }],
        activePatternSlotId: 'slot-0',
      }))
    );

    service.recallPatternSlot('track-1', 'slot-1');
    expect(service.tracks()[0].notes).toEqual([
      { id: 'n1', midi: 64, step: 4, length: 1, velocity: 0.8 },
    ]);
    expect(service.tracks()[0].activePatternSlotId).toBe('slot-1');
  });

  it('does nothing when recalling a scene that was never captured', () => {
    service.tracks.set([makeTrack({ activePatternSlotId: 'slot-0' })]);
    service.recallPatternSlot('track-1', 'slot-5');
    expect(service.tracks()[0].notes).toEqual([]);
    expect(service.tracks()[0].activePatternSlotId).toBe('slot-0');
  });

  it('undoes a scene capture, restoring the pre-capture pattern', () => {
    service.tracks.set([
      makeTrack({
        notes: [{ id: 'n1', midi: 60, step: 0, length: 1, velocity: 0.8 }],
      }),
    ]);
    service.capturePatternSlot('track-1', 'slot-2', 'Scene 3');

    history.undo();
    expect(service.tracks()[0].patternSlots?.length ?? 0).toBe(0);
    expect(service.tracks()[0].activePatternSlotId).toBeNull();
  });

  it('switching the active scene slot undoes back to the previous slot', () => {
    service.tracks.set([
      makeTrack({
        patternSlots: [
          {
            id: 'slot-0',
            name: 'Pattern 1',
            activeVersionId: 'v1',
            versions: [
              {
                id: 'v1',
                name: 'v1',
                steps: new Array(64).fill(false),
                notes: [],
              },
            ],
          },
        ],
        activePatternSlotId: 'slot-0',
      }),
    ]);

    // Slots must exist to be switched to (the guard prevents dangling ids);
    // give the track a second real slot and switch between them.
    const second = service.createPatternSlot('track-1', 'Verse')!;
    service.setActivePatternSlot('track-1', second);
    expect(service.tracks()[0].activePatternSlotId).toBe(second);
    history.undo();
    expect(service.tracks()[0].activePatternSlotId).toBe('slot-0');
  });

  describe('macro FX slots', () => {
    const withSlots = () =>
      service.tracks.set([
        makeTrack({
          fxSlots: [
            { id: 'fx1', type: 'Reverb', params: {}, enabled: true },
          ],
        }),
      ]);

    it('appends a slot and returns its id', () => {
      withSlots();
      const id = service.addFxSlot('track-1', 'Delay');
      expect(id).toBeTruthy();
      const slots = service.tracks()[0].fxSlots;
      expect(slots).toHaveLength(2);
      expect(slots[1].type).toBe('Delay');
      expect(slots[1].enabled).toBe(true);
      expect(slots[1].params).toEqual({});
    });

    it('undoes an added slot and returns null for an unknown track', () => {
      withSlots();
      service.addFxSlot('track-1', 'Compressor');
      expect(service.tracks()[0].fxSlots).toHaveLength(2);
      history.undo();
      expect(service.tracks()[0].fxSlots).toHaveLength(1);
      expect(service.addFxSlot('nope', 'Reverb')).toBeNull();
    });

    it('removes a slot and restores it on undo', () => {
      withSlots();
      service.removeFxSlot('track-1', 'fx1');
      expect(service.tracks()[0].fxSlots).toHaveLength(0);
      history.undo();
      expect(service.tracks()[0].fxSlots).toHaveLength(1);
      expect(service.tracks()[0].fxSlots[0].id).toBe('fx1');
    });

    it('ignores a removal for a slot that is not there', () => {
      withSlots();
      service.removeFxSlot('track-1', 'missing');
      expect(service.tracks()[0].fxSlots).toHaveLength(1);
    });

    it('writes a parameter value onto the slot', () => {
      withSlots();
      service.setFxSlotParam('track-1', 'fx1', 'decay', 4.2);
      expect(service.tracks()[0].fxSlots[0].params.decay).toBe(4.2);
    });

    it('coalesces a knob gesture so one drag undoes as one step', () => {
      withSlots();
      service.setFxSlotParam('track-1', 'fx1', 'wet', 10);
      service.setFxSlotParam('track-1', 'fx1', 'wet', 20);
      service.setFxSlotParam('track-1', 'fx1', 'wet', 30);
      expect(service.tracks()[0].fxSlots[0].params.wet).toBe(30);

      history.undo();
      // The whole drag is reversed at once, not just the last frame.
      expect(service.tracks()[0].fxSlots[0].params.wet).toBeUndefined();
    });

    it('toggles a slot bypass and undoes it', () => {
      withSlots();
      service.toggleFxSlot('track-1', 'fx1');
      expect(service.tracks()[0].fxSlots[0].enabled).toBe(false);
      history.undo();
      expect(service.tracks()[0].fxSlots[0].enabled).toBe(true);
    });
  });

  describe('per-step observers (AI session musicians)', () => {
    it('notifies a registered observer once per step', () => {
      const observer = jest.fn();
      service.onStep(observer);

      service.playStep(0, 1, 0.25);

      expect(observer).toHaveBeenCalledTimes(1);
      expect(observer).toHaveBeenCalledWith(0, 1, 0.25);
    });

    it('stops notifying after unsubscribe', () => {
      const observer = jest.fn();
      const off = service.onStep(observer);
      service.playStep(0, 1, 0.25);
      off();
      service.playStep(1, 1.25, 0.25);

      expect(observer).toHaveBeenCalledTimes(1);
    });

    it('renders the arrangement before the observers', () => {
      // The AI layer improvises *on top of* what the artist wrote: a generated
      // note must never land before (or instead of) the arranged part.
      const order: string[] = [];
      service.tracks.set([
        makeTrack({
          notes: [{ step: 0, midi: 60, length: 1, velocity: 0.8 }],
        }),
      ]);
      engineMock.triggerAttack.mockImplementation(() => order.push('arranged'));
      service.onStep(() => order.push('ai'));

      service.playStep(0, 1, 0.25);

      expect(order).toEqual(['arranged', 'ai']);
    });

    it('hands observers the swung time, not the raw grid time', () => {
      const observer = jest.fn();
      service.tracks.set([
        makeTrack({
          id: MusicManagerService.DRUM_TRACK_ID,
          type: 'drum',
          swingAmount: 0.4,
        }),
      ]);
      service.onStep(observer);

      service.playStep(1, 1, 0.25);

      // Step 1 is an offbeat: swingOffset * duration * 0.5 = 0.4 * 0.125.
      expect(observer).toHaveBeenCalledWith(1, 1.05, 0.25);
    });

    it('isolates a throwing observer so the transport keeps rendering', () => {
      const good = jest.fn();
      service.onStep(() => {
        throw new Error('bad AI part');
      });
      service.onStep(good);

      expect(() => service.playStep(0, 1, 0.25)).not.toThrow();
      expect(good).toHaveBeenCalledTimes(1);
    });

    it('supports several independent observers', () => {
      const first = jest.fn();
      const second = jest.fn();
      service.onStep(first);
      service.onStep(second);

      service.playStep(4, 2, 0.25);

      expect(first).toHaveBeenCalledWith(4, 2, 0.25);
      expect(second).toHaveBeenCalledWith(4, 2, 0.25);
    });
  });

  describe('sub-grid note timing (1/32 and 1/8T snaps)', () => {
    const scheduledTimeOf = (call: unknown[] | undefined) => call?.[2] as number;

    it('plays a half-step (1/32) note half a step late, not a step early', () => {
      // The 1/32 instrument snap stores step = x.5. The step gate floors that
      // to the surrounding step, so the fraction must be carried into the
      // schedule time or the note sounds on the wrong side of the grid.
      service.tracks.set([
        makeTrack({
          notes: [{ id: 'half', midi: 60, step: 4.5, length: 0.5, velocity: 0.8 }],
        }),
      ]);
      engineMock.triggerAttack.mockClear();

      service.playStep(4, 10, 0.25);

      expect(engineMock.triggerAttack).toHaveBeenCalledTimes(1);
      expect(scheduledTimeOf(engineMock.triggerAttack.mock.calls[0])).toBeCloseTo(
        10.125,
        6,
      );
    });

    it('plays a 1/8T triplet note a third of a step late', () => {
      service.tracks.set([
        makeTrack({
          notes: [{ id: 'trip', midi: 62, step: 4 + 4 / 3, length: 4 / 3, velocity: 0.8 }],
        }),
      ]);
      engineMock.triggerAttack.mockClear();

      service.playStep(5, 20, 0.3);

      expect(engineMock.triggerAttack).toHaveBeenCalledTimes(1);
      expect(scheduledTimeOf(engineMock.triggerAttack.mock.calls[0])).toBeCloseTo(
        20 + (4 / 3 - 1) * 0.3,
        6,
      );
    });

    it.each([90, 120, 174])(
      'keeps a triplet exactly a third late and 4/3 long at %i BPM',
      (bpm) => {
        const duration = 60 / bpm / 4;
        service.tracks.set([
          makeTrack({
            notes: [{ id: 'trip', midi: 62, step: 4 + 4 / 3, length: 4 / 3, velocity: 0.8 }],
          }),
        ]);
        engineMock.triggerAttack.mockClear();

        service.playStep(5, 10, duration);

        const call = engineMock.triggerAttack.mock.calls[0];
        expect(call[2]).toBeCloseTo(10 + duration / 3, 10);
        expect(call[4]).toBeCloseTo(duration * 4 / 3, 10);
      },
    );

    it('quantizes a per-step micro-offset onto whole PPQ ticks', () => {
      service.tracks.set([
        makeTrack({
          notes: [{ id: 'nudged', midi: 60, step: 4, length: 1, velocity: 0.8, microOffset: 1 / 3 }],
        }),
      ]);
      engineMock.triggerAttack.mockClear();

      service.playStep(4, 10, 0.25);

      // 1/3 step = 80 ticks at 960 PPQ; no decimal drift.
      expect(engineMock.triggerAttack.mock.calls[0][2]).toBeCloseTo(
        10 + (80 / 240) * 0.25,
        12,
      );
    });

    it('uses the engine ramp timing for offsets, lengths and diagnostics', () => {
      service.tracks.set([
        makeTrack({
          notes: [{ id: 'trip', midi: 62, step: 4 + 4 / 3, length: 1, velocity: 0.8 }],
        }),
      ]);
      engineMock.triggerAttack.mockClear();

      // A ramp makes a tick's duration position-dependent, so the sequencer
      // must ask the engine for the offset instead of scaling one step.
      const timing = {
        ...stepTiming(5, 0.3, 75, 90),
        secondsAtOffset: (ticks: number) => ticks * 0.001,
        secondsBetweenOffsets: (from: number, to: number) => (to - from) * 0.001,
      };
      service.playStep(5, 20, 0.3, 5, false, timing);

      expect(engineMock.triggerAttack.mock.calls[0][2]).toBeCloseTo(
        20 + 80 * 0.001,
        12,
      );
      expect(service.lastScheduledNote()).toMatchObject({
        trackName: 'Lead',
        step: 5,
        offsetTicks: 80,
        absoluteTick: 5 * 240 + 80,
        durationTicks: 240,
        bpm: 75,
      });
    });

    it.each([90, 120, 174])(
      'keeps global swing a half-step fraction at %i BPM',
      (bpm) => {
        const duration = 60 / bpm / 4;
        service.tracks.set([
          makeTrack({
            id: MusicManagerService.DRUM_TRACK_ID,
            type: 'drum',
            swingAmount: 0.4,
            notes: [{ id: 'hit', midi: 36, step: 1, length: 1, velocity: 0.8 }],
          }),
        ]);
        engineMock.triggerAttack.mockClear();

        service.playStep(1, 10, duration);

        expect(engineMock.triggerAttack.mock.calls[0][2]).toBeCloseTo(
          10 + duration * 0.2,
          10,
        );
      },
    );

    it('still schedules an on-grid note exactly on its step', () => {
      service.tracks.set([
        makeTrack({
          notes: [{ id: 'grid', midi: 64, step: 8, length: 1, velocity: 0.8 }],
        }),
      ]);
      engineMock.triggerAttack.mockClear();

      service.playStep(8, 30, 0.25);

      expect(engineMock.triggerAttack).toHaveBeenCalledTimes(1);
      expect(scheduledTimeOf(engineMock.triggerAttack.mock.calls[0])).toBe(30);
    });
  });
});

/**
 * Mirrors the slice of DynamicEffectsRack the macro FX chain drives, including
 * its append-on-create ordering, so the wiring can be asserted without a real
 * (node-building) rack.
 */
class FakeRack {
  inserts: Array<{
    id: string;
    plugin: {
      id: string;
      enabled: boolean;
      params: Array<{ id: string; value: number }>;
      setParam: jest.Mock;
    };
  }> = [];
  private seq = 0;

  addInsert(pluginId: string) {
    const entry = {
      id: `ins${++this.seq}`,
      plugin: {
        id: pluginId,
        enabled: true,
        // The knobs the panel exposes for an insert; the manager binds stored
        // slot values onto these.
        params: [
          { id: 'wet', value: 60 },
          { id: 'decay', value: 2.5 },
        ],
        setParam: jest.fn(),
      },
    };
    this.inserts.push(entry);
    return entry;
  }

  removeInsert(id: string) {
    this.inserts = this.inserts.filter((s) => s.id !== id);
  }

  moveInsert(id: string, index: number) {
    const i = this.inserts.findIndex((s) => s.id === id);
    if (i < 0) return;
    const [entry] = this.inserts.splice(i, 1);
    this.inserts.splice(Math.max(0, Math.min(index, this.inserts.length)), 0, entry);
  }

  toggleInsert(id: string) {
    const entry = this.inserts.find((s) => s.id === id);
    if (entry) entry.plugin.enabled = !entry.plugin.enabled;
  }
}

/**
 * The rack's Add Effect menu wrote `fxSlots` records that never reached an
 * AudioNode, so every effect it offered — Chorus included — was inaudible.
 */
describe('MusicManagerService macro FX slots (rack wiring)', () => {
  let service: MusicManagerService;
  let history: HistoryService;
  let rack: FakeRack;
  let measuredLufs = -70;
  let measuredTrackLevel = -70;

  const makeTrack = (overrides: any = {}) => ({
    id: 'track-1',
    name: 'Lead',
    type: 'midi',
    instrumentId: 'grand-piano',
    muted: false,
    soloed: false,
    volume: 0.8,
    gain: 0.8,
    pan: 0,
    clips: [],
    notes: [],
    steps: new Array(64).fill(false),
    fxSlots: [],
    sendA: 0,
    sendB: 0,
    effects: [],
    patternSlots: [],
    activePatternSlotId: null,
    ...overrides,
  });

  const pluginIds = () => rack.inserts.map((s) => s.plugin.id);

  beforeEach(() => {
    rack = new FakeRack();
    measuredLufs = -70;
    measuredTrackLevel = -70;
    const engineMock = {
      tempo: signal(120),
      visualStep: signal(0),
      setSongLengthSteps: jest.fn(),
      triggerAttack: jest.fn(),
      setBaseFaderGain: jest.fn(),
      setAbMatchGainDb: jest.fn(),
      setTrackAbMatchGainDb: jest.fn(),
      beginTrackAbMeasurement: jest.fn(),
      endTrackAbMeasurement: jest.fn(),
      getTrackMomentaryLevelDb: () => measuredTrackLevel,
      isPlaying: () => false,
      outputMomentaryLufs: () => measuredLufs,
      onScheduleStep: undefined as any,
      getTrackEffectsRack: jest.fn(() => rack),
      installTrackPluginInsert: jest.fn(),
    };

    TestBed.configureTestingModule({
      providers: [
        MusicManagerService,
        HistoryService,
        // Rack-wiring tests run against a desktop profile so the device cap
        // does not mask insert ordering/undo behavior.
        {
          provide: StudioDeviceProfileService,
          useValue: {
            budget: () => ({
              maxVoices: 32,
              maxActiveEffects: 8,
              maxTracks: 24,
            }),
          },
        },
        { provide: AudioEngineService, useValue: engineMock },
        { provide: ProjectService, useValue: { currentProject: signal(null) } },
        { provide: PluginStoreService, useValue: { preload: jest.fn() } },
        { provide: InstrumentsService, useValue: { getPresets: () => [] } },
        { provide: StemSeparationService, useValue: {} },
        { provide: StudioRecordingEngineService, useValue: {} },
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        {
          provide: TakeManagerService,
          useValue: { getCompNotesForStepNow: () => [] },
        },
      ],
    });
    service = TestBed.inject(MusicManagerService);
    history = TestBed.inject(HistoryService);
    service.tracks.set([makeTrack()]);
  });

  it('changes stereo width without moving the stored or live pan', () => {
    service.tracks.set([makeTrack({ pan: -0.2, stereoWidth: 0 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();

    service.updateStereoWidth('track-1', 60);
    expect(service.tracks()[0].stereoWidth).toBeCloseTo(0.6, 6);
    expect(service.tracks()[0].pan).toBeCloseTo(-0.2, 6);
    expect(engine.updateTrack).toHaveBeenLastCalledWith('track-1', {
      stereoWidth: 0.6,
    });

    service.updateTrackPan('track-1', -40);
    expect(service.tracks()[0].pan).toBeCloseTo(-0.4, 6);
    expect(service.tracks()[0].stereoWidth).toBeCloseTo(0.6, 6);
  });

  it('does not overwrite an enabled stereoWidth automation lane on each step', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([
      makeTrack({
        stereoWidth: 0.2,
        notes: [{ id: 'w', midi: 60, step: 0, length: 1, velocity: 0.8 }],
      }),
    ]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();
    const lane = automation.addLane('track-1', 'stereoWidth', {
      min: -1,
      max: 1,
    });
    automation.addPoint(lane.id, 0, 0.8);

    service.playStep(0, 1, 0.25);

    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      stereoWidth: 0.2,
    });
  });

  it('keeps the static width slider from bumping an active stereoWidth lane', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([makeTrack({ stereoWidth: 0 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();
    const lane = automation.addLane('track-1', 'stereoWidth', {
      min: -1,
      max: 1,
    });
    automation.addPoint(lane.id, 0, -1);

    service.updateStereoWidth('track-1', 100);
    expect(service.tracks()[0].stereoWidth).toBe(1);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      stereoWidth: 1,
    });

    history.undo();
    expect(service.tracks()[0].stereoWidth).toBe(0);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      stereoWidth: 0,
    });
  });

  it('does not overwrite an enabled volume automation lane on each step', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([
      makeTrack({
        gain: 0.2,
        notes: [{ id: 'v', midi: 60, step: 0, length: 1, velocity: 0.8 }],
      }),
    ]);
    const engine = (service as any).engine;
    engine.setBaseFaderGain = jest.fn();
    const lane = automation.addLane('track-1', 'volume', {
      min: 0,
      max: 1.5,
    });
    automation.addPoint(lane.id, 0, 0.8);

    service.playStep(0, 1, 0.25);

    expect(engine.setBaseFaderGain).not.toHaveBeenCalledWith('track-1', 0.2);
  });

  it('keeps the static volume slider from bumping an active volume lane', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([makeTrack({ gain: 0.8, volume: 0.8 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();
    const lane = automation.addLane('track-1', 'volume', {
      min: 0,
      max: 1.5,
    });
    automation.addPoint(lane.id, 0, 0.4);

    service.updateVolume('track-1', 0.2);

    expect(service.tracks()[0].gain).toBe(0.2);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      gain: 0.2,
    });

    history.undo();
    expect(service.tracks()[0].gain).toBe(0.8);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      gain: 0.8,
    });
  });

  it('keeps static send moves from bumping active send lanes', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([makeTrack({ sendA: 0.1, sendB: 0.2 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();
    const sendALane = automation.addLane('track-1', 'sendA', {
      min: 0,
      max: 1,
    });
    automation.addPoint(sendALane.id, 0, 0.8);
    const sendBLane = automation.addLane('track-1', 'sendB', {
      min: 0,
      max: 1,
    });
    automation.addPoint(sendBLane.id, 0, 0.7);

    service.updateSend('track-1', 'A', 0.5);
    expect(service.tracks()[0].sendA).toBe(0.5);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      sendA: 0.5,
    });

    history.undo();
    expect(service.tracks()[0].sendA).toBe(0.1);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      sendA: 0.1,
    });

    service.setChannelSend('track-1', 'sendB', 0.6);
    expect(service.tracks()[0].sendB).toBe(0.6);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      sendB: 0.6,
    });
  });

  it('writes E-H sends to the model and the live engine', () => {
    service.tracks.set([
      makeTrack({ sendE: 0, sendF: 0, sendG: 0, sendH: 0 }),
    ]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();

    service.updateSend('track-1', 'E', 0.4);
    expect(service.tracks()[0].sendE).toBe(0.4);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { sendE: 0.4 });

    service.updateSend('track-1', 'F', 0.5);
    expect(service.tracks()[0].sendF).toBe(0.5);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { sendF: 0.5 });

    service.updateSend('track-1', 'G', 0.6);
    expect(service.tracks()[0].sendG).toBe(0.6);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { sendG: 0.6 });

    service.updateSend('track-1', 'H', 0.7);
    expect(service.tracks()[0].sendH).toBe(0.7);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { sendH: 0.7 });

    service.setChannelSend('track-1', 'sendH', 0.8);
    expect(service.tracks()[0].sendH).toBe(0.8);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { sendH: 0.8 });
  });

  it('restores the stored level fallback when the last level lane is disabled', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([makeTrack({ gain: 0.4, volume: 0.4 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();
    const gainLane = automation.addLane('track-1', 'gain', {
      min: 0,
      max: 1.5,
    });
    automation.addPoint(gainLane.id, 0, 1.1);

    service.updateVolume('track-1', 0.5);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', { gain: 0.5 });

    const volumeLane = automation.addLane('track-1', 'volume', {
      min: 0,
      max: 1.5,
    });
    automation.addPoint(volumeLane.id, 0, 1.2);
    engine.updateTrack.mockClear();
    automation.setLaneEnabled(gainLane.id, false);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', { gain: 0.5 });

    automation.setLaneEnabled(volumeLane.id, false);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { gain: 0.5 });
  });

  it('restores stored pan, width, and send fallbacks when a lane is cleared or removed', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([
      makeTrack({
        gain: 0.8,
        volume: 0.8,
        pan: 0,
        stereoWidth: 0,
        sendA: 0.1,
        sendB: 0.2,
      }),
    ]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();

    const panLane = automation.addLane('track-1', 'pan', {
      min: -1,
      max: 1,
    });
    automation.addPoint(panLane.id, 0, 0.6);
    service.updateTrackPan('track-1', 25);
    automation.removeLane(panLane.id);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { pan: 0.25 });

    engine.updateTrack.mockClear();
    const widthLane = automation.addLane('track-1', 'stereoWidth', {
      min: -1,
      max: 1,
    });
    automation.addPoint(widthLane.id, 0, 0.7);
    service.updateStereoWidth('track-1', 50);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      stereoWidth: 0.5,
    });
    automation.removePoint(widthLane.id, 0);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', {
      stereoWidth: 0.5,
    });

    engine.updateTrack.mockClear();
    const reverbLane = automation.addLane('track-1', 'reverb', {
      min: 0,
      max: 1,
    });
    automation.addPoint(reverbLane.id, 0, 0.8);
    service.updateSend('track-1', 'A', 0.6);
    automation.setPoints(reverbLane.id, []);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { sendA: 0.6 });

    engine.updateTrack.mockClear();
    const sendBLane = automation.addLane('track-1', 'sendB', {
      min: 0,
      max: 1,
    });
    automation.addPoint(sendBLane.id, 0, 0.9);
    service.updateSend('track-1', 'B', 0.7);
    automation.removeLane(sendBLane.id);
    expect(engine.updateTrack).toHaveBeenCalledWith('track-1', { sendB: 0.7 });
  });

  it('keeps the static pan slider from bumping an active pan lane', () => {
    const automation = TestBed.inject(AutomationService);
    service.tracks.set([makeTrack({ pan: 0 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();
    const lane = automation.addLane('track-1', 'pan', {
      min: -1,
      max: 1,
    });
    automation.addPoint(lane.id, 0, -1);

    service.updateTrackPan('track-1', 100);

    expect(service.tracks()[0].pan).toBe(1);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      pan: 1,
    });

    history.undo();
    expect(service.tracks()[0].pan).toBe(0);
    expect(engine.updateTrack).not.toHaveBeenCalledWith('track-1', {
      pan: 0,
    });
  });

  it('coalesces repeated stereo width changes into one undo entry', () => {
    service.tracks.set([makeTrack({ pan: -0.3, stereoWidth: 0.1 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();

    service.updateStereoWidth('track-1', 10);
    service.updateStereoWidth('track-1', 40);
    service.updateStereoWidth('track-1', 70);

    expect(history.undoCount()).toBe(1);
    expect(service.tracks()[0].pan).toBeCloseTo(-0.3, 6);
    expect(service.tracks()[0].stereoWidth).toBeCloseTo(0.7, 6);

    history.undo();
    expect(service.tracks()[0].pan).toBeCloseTo(-0.3, 6);
    expect(service.tracks()[0].stereoWidth).toBeCloseTo(0.1, 6);
    expect(engine.updateTrack).toHaveBeenLastCalledWith('track-1', {
      stereoWidth: 0.1,
    });

    history.redo();
    expect(service.tracks()[0].pan).toBeCloseTo(-0.3, 6);
    expect(service.tracks()[0].stereoWidth).toBeCloseTo(0.7, 6);
    expect(engine.updateTrack).toHaveBeenLastCalledWith('track-1', {
      stereoWidth: 0.7,
    });
  });

  it('undoes and redoes stereo width changes', () => {
    service.tracks.set([makeTrack({ pan: -0.3, stereoWidth: 0.1 })]);
    const engine = (service as any).engine;
    engine.updateTrack = jest.fn();

    service.updateStereoWidth('track-1', 60);
    expect(service.tracks()[0].pan).toBeCloseTo(-0.3, 6);
    expect(service.tracks()[0].stereoWidth).toBeCloseTo(0.6, 6);

    history.undo();
    expect(service.tracks()[0].pan).toBeCloseTo(-0.3, 6);
    expect(service.tracks()[0].stereoWidth).toBeCloseTo(0.1, 6);
    expect(engine.updateTrack).toHaveBeenLastCalledWith('track-1', {
      stereoWidth: 0.1,
    });

    history.redo();
    expect(service.tracks()[0].pan).toBeCloseTo(-0.3, 6);
    expect(service.tracks()[0].stereoWidth).toBeCloseTo(0.6, 6);
    expect(engine.updateTrack).toHaveBeenLastCalledWith('track-1', {
      stereoWidth: 0.6,
    });
  });

  it('keeps pan and stereo width independent when a snapshot loads', () => {
    (service as any).takeManager.restore = jest.fn();
    service.loadProject({
      tracks: [
        makeTrack({ id: 'a', pan: 0, stereoWidth: 0.6 }),
        makeTrack({ id: 'b', pan: -0.4, stereoWidth: 0 }),
      ],
    });

    expect(service.tracks().map((track) => [track.pan, track.stereoWidth])).toEqual([
      [0, 0.6],
      [-0.4, 0],
    ]);
  });

  it('adds a Chorus from the Add Effect menu as a real insert', () => {
    const id = service.addFxSlot('track-1', 'Chorus');

    expect(id).toBeTruthy();
    expect(pluginIds()).toEqual(['smuve.chorus.v1']);
  });

  it('maps every effect the menu offers that has a plugin behind it', () => {
    for (const type of [
      'Reverb',
      'Delay',
      'Compressor',
      'EQ',
      'Saturation',
      'Chorus',
    ]) {
      service.addFxSlot('track-1', type);
    }

    expect(pluginIds()).toEqual([
      'smuve.reverb.v1',
      'smuve.delay.v1',
      'smuve.compressor.v1',
      'smuve.eq.v1',
      'smuve.distortion.v1',
      'smuve.chorus.v1',
    ]);
  });

  it('pushes a slot knob onto the live plugin, on add and on every edit', () => {
    service.addFxSlot('track-1', 'Reverb');
    const slotId = service.tracks()[0].fxSlots[0].id;
    const plugin = rack.inserts[0].plugin;

    service.setFxSlotParam('track-1', slotId, 'wet', 70);
    expect(plugin.setParam).toHaveBeenCalledWith('wet', 70);

    // A second edit must reach the plugin as well — the sync runs per write,
    // not only when the insert is created.
    service.setFxSlotParam('track-1', slotId, 'decay', 4);
    expect(plugin.setParam).toHaveBeenCalledWith('decay', 4);
  });

  it('leaves a slot with no plugin behind it data-only', () => {
    service.addFxSlot('track-1', 'Filter');

    expect(rack.inserts).toHaveLength(0);
    expect(service.tracks()[0].fxSlots).toHaveLength(1);
  });

  it('removes the insert when its slot goes away', () => {
    service.addFxSlot('track-1', 'Chorus');
    const slotId = service.tracks()[0].fxSlots[0].id;

    service.removeFxSlot('track-1', slotId);

    expect(rack.inserts).toHaveLength(0);
  });

  it('undoing an add releases the insert too', () => {
    service.addFxSlot('track-1', 'Chorus');
    expect(rack.inserts).toHaveLength(1);

    history.undo();

    expect(rack.inserts).toHaveLength(0);
  });

  it('mirrors a slot bypass onto its plugin, and back on undo', () => {
    service.addFxSlot('track-1', 'Chorus');
    const slotId = service.tracks()[0].fxSlots[0].id;
    expect(rack.inserts[0].plugin.enabled).toBe(true);

    service.toggleFxSlot('track-1', slotId);
    expect(rack.inserts[0].plugin.enabled).toBe(false);

    history.undo();
    expect(rack.inserts[0].plugin.enabled).toBe(true);
  });

  it('seats inserts in the order the slots are displayed in', () => {
    service.tracks.set([
      makeTrack({
        fxSlots: [
          { id: 'fx1', type: 'Reverb', params: {}, enabled: true },
          { id: 'fx2', type: 'Chorus', params: {}, enabled: true },
          { id: 'fx3', type: 'EQ', params: {}, enabled: true },
        ],
      }),
    ]);

    service.toggleFxSlot('track-1', 'fx3');

    expect(pluginIds()).toEqual([
      'smuve.reverb.v1',
      'smuve.chorus.v1',
      'smuve.eq.v1',
    ]);
    // Only the toggled slot is bypassed; the chain order is untouched.
    expect(rack.inserts.map((s) => s.plugin.enabled)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('re-seats a slot an undo puts back in front of the chain', () => {
    service.tracks.set([
      makeTrack({
        fxSlots: [
          { id: 'fx1', type: 'Reverb', params: {}, enabled: true },
          { id: 'fx2', type: 'Chorus', params: {}, enabled: true },
        ],
      }),
    ]);
    service.toggleFxSlot('track-1', 'fx1');
    service.removeFxSlot('track-1', 'fx1');
    expect(pluginIds()).toEqual(['smuve.chorus.v1']);

    history.undo();

    // Re-created inserts append, so they must be re-seated to the slot order.
    expect(pluginIds()).toEqual(['smuve.reverb.v1', 'smuve.chorus.v1']);
    expect(rack.inserts.map((s) => s.plugin.enabled)).toEqual([false, true]);
  });

  it('picks up a chain written outside the manager (AI / neural mixer path)', () => {
    service.tracks.update((ts) =>
      ts.map((t) => ({
        ...t,
        fxSlots: [{ id: 'ai1', type: 'Chorus', params: {}, enabled: true }],
      })),
    );
    expect(rack.inserts).toHaveLength(0);

    service.syncTrackFxChain('track-1');

    expect(pluginIds()).toEqual(['smuve.chorus.v1']);
  });

  it('bypasses every macro insert on the live rack during A/B, and restores on undo', () => {
    service.tracks.set([
      makeTrack({
        fxSlots: [
          { id: 'fx1', type: 'Reverb', params: {}, enabled: true },
          { id: 'fx2', type: 'Chorus', params: {}, enabled: true },
        ],
      }),
    ]);
    service.syncTrackFxChain('track-1');
    expect(rack.inserts.map((slot) => slot.plugin.enabled)).toEqual([
      true,
      true,
    ]);

    service.toggleAllInsertsBypass('track-1');

    expect(rack.inserts.map((slot) => slot.plugin.enabled)).toEqual([
      false,
      false,
    ]);

    history.undo();

    expect(rack.inserts.map((slot) => slot.plugin.enabled)).toEqual([
      true,
      true,
    ]);
  });

  it('applies global A/B to every track and preserves per-track A/B', () => {
    service.tracks.set([
      {
        ...makeTrack(),
        fxSlots: [{ id: 'fx1', type: 'Reverb', params: {}, enabled: true }],
        pluginIds: ['smuve.saturation.v2'],
      },
      {
        ...makeTrack({ id: 'track-2', name: 'Pad' }),
        pluginIds: ['smuve.chorus.v1'],
        insertsBypassed: true,
      },
    ]);
    service.syncTrackFxChain('track-1');

    service.toggleGlobalInsertsBypass();

    expect(service.globalInsertsBypassed()).toBe(true);
    expect(service.activeEffectCount('track-1')).toBe(0);
    expect(service.activeEffectCount('track-2')).toBe(0);
    expect(rack.inserts.map((slot) => slot.plugin.enabled)).toEqual([false]);

    service.toggleGlobalInsertsBypass();

    expect(service.globalInsertsBypassed()).toBe(false);
    expect(service.activeEffectCount('track-1')).toBe(2);
    expect(service.activeEffectCount('track-2')).toBe(0);
    expect(service.tracks()[1].insertsBypassed).toBe(true);
    expect(rack.inserts.map((slot) => slot.plugin.enabled)).toEqual([true]);
  });

  it('engages momentary global A/B without changing the latch', () => {
    service.tracks.set([
      {
        ...makeTrack(),
        fxSlots: [{ id: 'fx1', type: 'Reverb', params: {}, enabled: true }],
      },
    ]);
    service.syncTrackFxChain('track-1');

    service.setGlobalInsertsBypassMomentary(true);

    expect(service.globalInsertsBypassed()).toBe(false);
    expect(service.isGlobalInsertsBypassed()).toBe(true);
    expect(service.activeEffectCount('track-1')).toBe(0);
    expect(rack.inserts.map((slot) => slot.plugin.enabled)).toEqual([false]);

    service.setGlobalInsertsBypassMomentary(false);

    expect(service.isGlobalInsertsBypassed()).toBe(false);
    expect(service.activeEffectCount('track-1')).toBe(1);
    expect(rack.inserts.map((slot) => slot.plugin.enabled)).toEqual([true]);
  });

  it('measures both A/B sides and trims only the bypassed path', async () => {
    jest.useFakeTimers();
    const engine = (service as any).engine;
    engine.isPlaying = () => true;
    service.tracks.set([
      {
        ...makeTrack(),
        fxSlots: [{ id: 'fx1', type: 'Reverb', params: {}, enabled: true }],
      },
    ]);
    service.syncTrackFxChain('track-1');

    try {
      measuredLufs = -13;
      const pending = service.toggleAbLevelMatch();
      await Promise.resolve();
      await Promise.resolve();
      expect(service.isGlobalInsertsBypassed()).toBe(false);

      jest.advanceTimersByTime(650);
      await Promise.resolve();
      await Promise.resolve();
      measuredLufs = -15;

      jest.advanceTimersByTime(650);
      const result = await pending;

      expect(result).toMatchObject({ enabled: true });
      expect(service.abLevelMatchEnabled()).toBe(true);
      expect(service.abLevelMatchGainDb()).toBe(2);
      // Current state is processed, so the trim is not applied yet.
      expect(engine.setAbMatchGainDb).toHaveBeenLastCalledWith(0);

      service.toggleGlobalInsertsBypass();
      expect(service.isGlobalInsertsBypassed()).toBe(true);
      expect(engine.setAbMatchGainDb).toHaveBeenLastCalledWith(2);

      service.toggleGlobalInsertsBypass();
      expect(engine.setAbMatchGainDb).toHaveBeenLastCalledWith(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('measures one strip and trims it without stacking on global A/B', async () => {
    jest.useFakeTimers();
    const engine = (service as any).engine;
    engine.isPlaying = () => true;
    service.tracks.set([
      {
        ...makeTrack(),
        fxSlots: [{ id: 'fx1', type: 'Reverb', params: {}, enabled: true }],
      },
    ]);
    service.syncTrackFxChain('track-1');

    try {
      measuredTrackLevel = -10;
      const pending = service.toggleTrackAbLevelMatch('track-1');
      await Promise.resolve();
      await Promise.resolve();
      expect(service.isTrackInsertsBypassed(service.tracks()[0])).toBe(false);

      jest.advanceTimersByTime(650);
      await Promise.resolve();
      await Promise.resolve();
      measuredTrackLevel = -13;

      jest.advanceTimersByTime(650);
      const result = await pending;

      expect(result).toMatchObject({ enabled: true });
      expect(service.isTrackAbLevelMatchEnabled('track-1')).toBe(true);
      expect(service.getTrackAbLevelMatchGainDb('track-1')).toBe(3);
      expect(engine.setTrackAbMatchGainDb).toHaveBeenLastCalledWith('track-1', 0);
      expect(engine.beginTrackAbMeasurement).toHaveBeenCalledWith('track-1');
      expect(engine.endTrackAbMeasurement).toHaveBeenCalledWith('track-1');

      service.toggleAllInsertsBypass('track-1');
      expect(service.tracks()[0].insertsBypassed).toBe(true);
      expect(engine.setTrackAbMatchGainDb).toHaveBeenLastCalledWith('track-1', 3);

      service.toggleGlobalInsertsBypass();
      expect(service.isGlobalInsertsBypassed()).toBe(true);
      expect(engine.setTrackAbMatchGainDb).toHaveBeenLastCalledWith('track-1', 0);

      service.toggleGlobalInsertsBypass();
      expect(engine.setTrackAbMatchGainDb).toHaveBeenLastCalledWith('track-1', 3);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('MusicManagerService recording teardown', () => {
  const configure = (
    engine: unknown,
    audioEngineOverrides: Record<string, unknown> = {},
  ) => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        MusicManagerService,
        HistoryService,
        {
          provide: AudioEngineService,
          useValue: {
            tempo: signal(120),
            visualStep: signal(0),
            setSongLengthSteps: jest.fn(),
            triggerAttack: jest.fn(),
            setBaseFaderGain: jest.fn(),
            ...audioEngineOverrides,
          },
        },
        { provide: ProjectService, useValue: { currentProject: signal(null) } },
        { provide: PluginStoreService, useValue: { preload: jest.fn() } },
        { provide: InstrumentsService, useValue: { getPresets: () => [] } },
        { provide: StemSeparationService, useValue: {} },
        { provide: StudioRecordingEngineService, useValue: engine },
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        { provide: TakeManagerService, useValue: { getCompNotesForStepNow: () => [] } },
      ],
    });
    return TestBed.inject(MusicManagerService);
  };

  it('resolves stopRecording only once the engine has flushed and persisted the take', async () => {
    let release!: () => void;
    const engine = {
      stopRecording: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      ),
    };
    const service = configure(engine);

    let settled = false;
    const pending = service.stopRecording('track-1').then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(engine.stopRecording).toHaveBeenCalledTimes(1);
    // The promise used to resolve instantly while the take was still in flight.
    expect(settled).toBe(false);

    release();
    await pending;
    expect(settled).toBe(true);
  });

  it('resolves without throwing when the engine cannot stop', async () => {
    const service = configure({});

    await expect(service.stopRecording('track-1')).resolves.toBeNull();
  });

  it('places a finished pass on its destination track as an audio clip', () => {
    const service = configure({});
    service.tracks.set([
      { id: 'track-1', name: 'Lead', clips: [], notes: [], steps: [] } as any,
    ]);
    const buffer = { duration: 2 } as AudioBuffer;

    const placement = service.placeRecordedTake({
      trackId: 'track-1',
      name: 'Take 10:00:00',
      buffer,
      startStep: 32, // bar 2
      tempo: 120,
    });

    expect(placement).toEqual({
      trackId: 'track-1',
      trackName: 'Lead',
      clipId: expect.any(String),
      startBar: 2,
      lengthBars: 1,
    });
    const clip = service.tracks()[0].clips[0] as any;
    expect(clip).toMatchObject({
      name: 'Take 10:00:00',
      start: 2,
      length: 1,
      type: 'audio',
      audioRefId: placement!.clipId,
      clipGain: 1,
    });
    // The clip resolves its PCM through the reference cache, which is what
    // playback, save/restore and stem export all read.
    expect(service.stemAudioCache.get(placement!.clipId)).toBe(buffer);

    TestBed.inject(HistoryService).undo();
    expect(service.tracks()[0].clips).toHaveLength(0);
  });

  it('trims the pre-roll from the WAV head before caching the clip', () => {
    const pcm = new Float32Array([1, 2, 3, 4]);
    const copyToChannel = jest.fn();
    const trimmed = { copyToChannel, duration: 3 / 48000 };
    const service = configure({}, {
      ctx: { createBuffer: jest.fn(() => trimmed) },
    });
    service.tracks.set([
      { id: 'track-1', name: 'Lead', clips: [], notes: [], steps: [] } as any,
    ]);
    const buffer = {
      duration: 4 / 48000,
      length: 4,
      numberOfChannels: 1,
      sampleRate: 48000,
      getChannelData: jest.fn(() => pcm),
    } as unknown as AudioBuffer;

    const placement = service.placeRecordedTake({
      trackId: 'track-1',
      name: 'Take',
      buffer,
      startStep: 0,
      tempo: 120,
      trimSeconds: 1 / 48000,
    });

    // One leading sample dropped, the rest copied into the cached take.
    expect(copyToChannel).toHaveBeenCalledWith(pcm.subarray(1), 0);
    expect(service.stemAudioCache.get(placement!.clipId)).toBe(trimmed);
  });

  it('places a WAV take as a bounded streamed clip and trims from its stream origin', async () => {
    const service = configure({});
    service.tracks.set([
      { id: 'track-1', name: 'Lead', clips: [], notes: [], steps: [] } as any,
    ]);
    const streamer = await createWavSampleStreamer(makeWavBlob(4, 8000, 1), {
      maxResidentSeconds: 2,
    });
    expect(streamer).toBeTruthy();

    const placement = service.placeRecordedTake({
      trackId: 'track-1',
      name: 'Long Take',
      buffer: streamer!.getResidentBuffer()!,
      streamer: streamer!,
      startStep: 0,
      tempo: 120,
      trimSeconds: 1,
    });

    expect(placement).toMatchObject({ startBar: 0, lengthBars: 1.5 });
    const clip = service.tracks()[0].clips[0] as any;
    expect(clip.clipStreamer).toBe(streamer);
    expect(clip.clipOriginSeconds).toBe(1);
    expect(clip.clipLengthSeconds).toBeCloseTo(3, 5);
    expect(clip.clipSampleRate).toBe(8000);
    expect(clip.clipChannels).toBe(1);
    expect(service.stemAudioCache.get(placement!.clipId)?.duration).toBeLessThanOrEqual(2.01);
    expect(streamer!.getResidentBuffer()!.duration).toBeLessThanOrEqual(2.01);
    streamer!.destroy();
  });

  it('streams five cached stem WAV blobs as audio tracks without decoding them', async () => {
    const decodeAudioData = jest.fn().mockRejectedValue(new Error('must not decode'));
    const service = configure({}, { ctx: { decodeAudioData } });
    const wav = await makeWavBlob(2, 8000, 1).arrayBuffer();
    const stem = { wav, duration: 2, sampleRate: 8000, channels: 1 };

    await service.addStreamedStemsAsAudioTracks({
      vocals: stem,
      drums: stem,
      bass: stem,
      instrumental: stem,
      other: stem,
    });

    const tracks = service.tracks();
    expect(tracks).toHaveLength(5);
    const clips = tracks.map((track) => track.clips[0] as any);
    expect(clips.map((clip) => clip.name)).toEqual([
      '🎤 Vocals',
      '🥁 Drums',
      '🎸 Bass',
      '🎹 Instrumental',
      '🎺 Other',
    ]);
    expect(
      clips.every(
        (clip) =>
          clip.type === 'audio' &&
          typeof clip.clipStreamer?.getResidentBuffer === 'function',
      ),
    ).toBe(true);
    expect(
      clips.every(
        (clip) =>
          clip.clipOriginSeconds === 0 &&
          clip.clipLengthSeconds === 2 &&
          clip.clipSampleRate === 8000 &&
          clip.clipChannels === 1,
      ),
    ).toBe(true);
    expect(service.stemAudioCache.size).toBe(0);
    expect(decodeAudioData).not.toHaveBeenCalled();

    const streamers = clips.map((clip) => clip.clipStreamer);
    const history = TestBed.inject(HistoryService);
    history.undo();
    expect(service.tracks()).toHaveLength(0);
    history.redo();
    expect(service.tracks()).toHaveLength(5);
    expect(service.tracks()[0].clips[0].clipStreamer).toBe(streamers[0]);
    streamers.forEach((streamer) => streamer.destroy());
  });

  it('leaves the arrangement untouched when the destination track is gone', () => {
    const service = configure({});
    const placement = service.placeRecordedTake({
      trackId: 'missing',
      name: 'Take',
      buffer: { duration: 1 } as AudioBuffer,
      startStep: 0,
      tempo: 120,
    });
    expect(placement).toBeNull();
    expect(service.tracks()).toHaveLength(0);
  });
});

/**
 * The live plugin chain is hosted by the audio thread, so the manager's job is
 * only to hand the engine a provider it can poll and to release the insert when
 * the track goes away.
 */
describe('MusicManagerService live plugin insert wiring', () => {
  const slot = {
    id: 'smuve.saturation.v2',
    kernel: 'saturate',
    params: new Float32Array([0.4, 1, 0]),
  };

  const installTrackPluginInsert = jest.fn();
  const releaseTrackPluginInsert = jest.fn();
  const liveInsertSlot = jest.fn(() => slot);
  const preload = jest.fn();

  let service: MusicManagerService;
  let history: HistoryService;

  const makeTrack = () => ({
    id: 'track-1',
    name: 'Lead',
    type: 'midi',
    instrumentId: 'grand-piano',
    muted: false,
    soloed: false,
    volume: 0.8,
    gain: 0.8,
    pan: 0,
    clips: [],
    notes: [],
    steps: new Array(64).fill(false),
    fxSlots: [],
    pluginIds: [] as string[],
    sendA: 0,
    sendB: 0,
    effects: [],
    patternSlots: [],
    activePatternSlotId: null,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    liveInsertSlot.mockReturnValue(slot);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        MusicManagerService,
        HistoryService,
        {
          provide: AudioEngineService,
          useValue: {
            tempo: signal(120),
            visualStep: signal(0),
            setSongLengthSteps: jest.fn(),
            triggerAttack: jest.fn(),
            setBaseFaderGain: jest.fn(),
            setTrackAbMatchGainDb: jest.fn(),
            installTrackPluginInsert,
            releaseTrackPluginInsert,
            removeTrackRouting: jest.fn(),
            setTrackBus: jest.fn(),
          },
        },
        { provide: ProjectService, useValue: { currentProject: signal(null) } },
        { provide: PluginStoreService, useValue: { preload, liveInsertSlot } },
        { provide: InstrumentsService, useValue: { getPresets: () => [] } },
        { provide: StemSeparationService, useValue: {} },
        { provide: StudioRecordingEngineService, useValue: {} },
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        {
          provide: TakeManagerService,
          useValue: { getCompNotesForStepNow: () => [] },
        },
      ],
    });

    service = TestBed.inject(MusicManagerService);
    history = TestBed.inject(HistoryService);
    service.tracks.set([makeTrack()]);
  });

  it('installs the track insert with a provider that resolves slots through the store', () => {
    service.setTrackPlugins('track-1', ['smuve.saturation.v2']);

    expect(preload).toHaveBeenCalledWith(['smuve.saturation.v2']);
    const [trackId, ids, provider] = installTrackPluginInsert.mock.calls[0];
    expect(trackId).toBe('track-1');
    expect(ids).toEqual(['smuve.saturation.v2']);
    expect(provider(['smuve.saturation.v2'])).toEqual([slot]);
  });

  it('reinstalls the previous chain when the edit is undone', () => {
    service.setTrackPlugins('track-1', ['smuve.saturation.v2']);
    installTrackPluginInsert.mockClear();

    history.undo();

    const [trackId, ids, provider] = installTrackPluginInsert.mock.calls[0];
    expect(trackId).toBe('track-1');
    expect(ids).toEqual([]);
    expect(provider([])).toEqual([]);
  });

  it('bypasses a live plugin without removing it from the chain, and restores on undo', () => {
    service.setTrackPlugins('track-1', ['smuve.saturation.v2']);
    installTrackPluginInsert.mockClear();

    service.toggleTrackPluginBypass('track-1', 'smuve.saturation.v2');

    expect(service.tracks()[0].pluginIds).toEqual(['smuve.saturation.v2']);
    expect(service.tracks()[0].bypassedPluginIds).toEqual([
      'smuve.saturation.v2',
    ]);
    expect(installTrackPluginInsert).toHaveBeenLastCalledWith(
      'track-1',
      [],
      expect.any(Function),
    );

    history.undo();

    expect(service.tracks()[0].bypassedPluginIds).toEqual([]);
    expect(installTrackPluginInsert).toHaveBeenLastCalledWith(
      'track-1',
      ['smuve.saturation.v2'],
      expect.any(Function),
    );
  });

  it('bypasses the whole insert chain as one undoable A/B step', () => {
    service.tracks.set([
      {
        ...makeTrack(),
        fxSlots: [{ id: 'fx1', type: 'Reverb', params: {}, enabled: true }],
        pluginIds: ['smuve.saturation.v2'],
      },
    ]);
    installTrackPluginInsert.mockClear();

    service.toggleAllInsertsBypass('track-1');

    expect(service.tracks()[0].insertsBypassed).toBe(true);
    expect(service.tracks()[0].fxSlots[0].enabled).toBe(true);
    expect(service.activeEffectCount('track-1')).toBe(0);
    expect(installTrackPluginInsert).toHaveBeenLastCalledWith(
      'track-1',
      [],
      expect.any(Function),
    );

    history.undo();

    expect(service.tracks()[0].insertsBypassed).toBe(false);
    expect(service.tracks()[0].fxSlots[0].enabled).toBe(true);
    expect(service.activeEffectCount('track-1')).toBe(2);
    expect(installTrackPluginInsert).toHaveBeenLastCalledWith(
      'track-1',
      ['smuve.saturation.v2'],
      expect.any(Function),
    );
  });

  it('releases the live insert when a track is deleted, and restores it on undo', () => {
    service.tracks.set([{ ...makeTrack(), pluginIds: ['smuve.saturation.v2'] }]);

    service.removeTrack('track-1');

    expect(releaseTrackPluginInsert).toHaveBeenCalledWith('track-1');

    history.undo();

    const [trackId, ids] = installTrackPluginInsert.mock.calls[0];
    expect(trackId).toBe('track-1');
    expect(ids).toEqual(['smuve.saturation.v2']);
    expect(service.tracks().map((t) => t.id)).toEqual(['track-1']);
  });

  it('sizes the song through a mid-song meter change when a note ends on a bar line', () => {
    const engine = (service as any).engine;
    const starts = [0, 16, 32, 44, 56, 68];
    const stepAtBar = (bar: number) => {
      const whole = Math.max(0, Math.floor(bar));
      const start = starts[Math.min(starts.length - 1, whole)];
      const next = starts[Math.min(starts.length - 1, whole + 1)];
      return Math.round(start + (next - start) * Math.max(0, bar - whole));
    };
    const barAtStep = (step: number) => {
      let bar = 0;
      while (bar + 1 < starts.length && starts[bar + 1] <= step) bar++;
      return bar;
    };
    engine.stepAtBar = stepAtBar;
    engine.barAtStep = barAtStep;
    engine.barCountForStep = (step: number) =>
      step > 0 ? barAtStep(step - 1) + 1 : 1;
    engine.stepsForBars = (start: number, bars: number) =>
      stepAtBar(start + bars) - stepAtBar(start);

    try {
      service.activeLoopBars.set(4);
      service.structure.set([]);
      const base = service.tracks()[0];
      service.tracks.set([
        {
          ...base,
          notes: [{ id: 'tail', midi: 60, step: 44, length: 12, velocity: 0.8 }],
        } as any,
      ]);

      // The note exactly fills bar 4 (44–56), so the next bar is not occupied.
      expect(service.arrangementEndBar()).toBe(4);

      TestBed.flushEffects();
      // Five bars: two 4/4 bars and three 3/4 bars (one as the tail).
      expect(engine.setSongLengthSteps).toHaveBeenLastCalledWith(68);
    } finally {
      delete engine.stepAtBar;
      delete engine.barAtStep;
      delete engine.barCountForStep;
      delete engine.stepsForBars;
    }
  });

  it('reports the last occupied bar so song length follows the arrangement', () => {
    service.addAudioTrack({
      id: 'track-far',
      name: 'Outro',
      color: '#0E7C7B',
      buffer: { duration: 4, sampleRate: 48000, numberOfChannels: 1 } as AudioBuffer,
      offset: 0,
    });
    service.addClipToTrack('track-far', {
      start: 90,
      length: 4,
      name: 'Far clip',
    });

    expect(service.arrangementEndBar()).toBe(94);
  });

  it('captures a scene into an undoable arrangement block', () => {
    const base = service.tracks()[0];
    service.tracks.set([
      {
        ...base,
        activePatternSlotId: 'slot-a',
        steps: [true],
        patternSlots: [
          {
            id: 'slot-a',
            name: 'Verse Keys',
            activeVersionId: 'v1',
            versions: [{ id: 'v1', steps: [true], notes: [] }],
          },
        ],
      } as any,
    ]);

    expect(service.appendSceneToArrangement(0, 4)).toBe(1);

    const clip = service.tracks()[0].clips[0];
    expect(clip).toMatchObject({
      start: 0,
      length: 4,
      name: 'Verse Keys',
      type: 'midi',
      patternSlotId: 'slot-a',
    });
    expect(service.arrangementEndBar()).toBe(4);

    history.undo();
    expect(service.tracks()[0].clips).toHaveLength(0);
  });

  it('stamps clipStreamer admission fields on addAudioTrack and dispatches streamed vs classic clips in playStep', () => {
    const triggerSampler = jest.fn();
    (service as any).engine.triggerSampler = triggerSampler;
    (service as any).engine.calculatePlaybackRate = jest.fn(() => 1);

    const mockBuffer = {
      duration: 12,
      sampleRate: 48000,
      numberOfChannels: 1,
    } as AudioBuffer;
    const streamer = {
      setPlayhead: jest.fn(),
      getResidentBuffer: jest.fn(() => mockBuffer),
      advancePlayhead: jest.fn(),
      getSampleRate: jest.fn(() => 48000),
      getChannelCount: jest.fn(() => 1),
    } as any;

    service.addAudioTrack({
      id: 'track-streamed',
      name: 'Streamed Stem',
      color: '#0E7C7B',
      buffer: mockBuffer,
      offset: 0,
      clipStreamer: streamer,
      clipOriginSeconds: 1.5,
      clipLengthSeconds: 12,
      clipSampleRate: 48000,
      clipChannels: 1,
      reversed: false,
      clipGain: 1.0,
      importReversedFlag: false,
    });

    // Verify the streamed clip still carries clipStreamer after construction so
    // playStep can dispatch through the streamer path.
    expect(service.tracks().find((t) => t.id === 'track-streamed')!.clips[0].clipStreamer).toBe(streamer);

    const added = service.tracks().find((t) => t.id === 'track-streamed')!;
    const clip: any = added.clips[0];
    expect(clip.clipStreamer).toBe(streamer);
    expect(clip.clipOriginSeconds).toBe(1.5);
    expect(clip.clipLengthSeconds).toBe(12);
    expect(clip.clipSampleRate).toBe(48000);
    expect(clip.clipChannels).toBe(1);

    service.playStep(0, 0.5, 0.125);
    expect(streamer.setPlayhead).toHaveBeenCalledWith(1.5 * 48000);
    expect(triggerSampler).toHaveBeenCalledWith(
      'track-streamed',
      streamer,
      0.5,
      1.0,
      0,
      expect.any(Number),
      1,
      0,
      0,
      1.5,
      12,
      48000,
      1,
      true,
      0,
      [],
      'linear'
    );

    // Classic short clip (no clipStreamer) still triggers with its AudioBuffer
    triggerSampler.mockClear();
    service.addAudioTrack({
      id: 'track-classic',
      name: 'Short Hit',
      color: '#E11D48',
      buffer: mockBuffer,
      offset: 0,
      clipStreamer: null,
      reversed: false,
      clipGain: 1.0,
    });
    service.playStep(0, 1.0, 0.125);
    expect(triggerSampler).toHaveBeenCalledWith(
      'track-classic',
      mockBuffer,
      1.0,
      1.0,
      0,
      expect.any(Number),
      1,
      0,
      0,
      0,
      expect.any(Number),
      48000,
      2,
      true,
      0,
      [],
      'linear'
    );

    // Reversed classic clip (no clipStreamer) — engine.reverseBuffer flips the
    // source buffer and triggerSampler receives the reversed AudioBuffer.
    triggerSampler.mockClear();
    const classicClipId = service.tracks().find((t) => t.id === 'track-classic')!.clips[0].id;
    service.updateClip('track-classic', classicClipId, { reversed: true });
    const mockReversedBuffer = {
      duration: 12,
      sampleRate: 48000,
      numberOfChannels: 1,
      getChannelData: jest.fn((channelIndex: number) =>
        mockBuffer.getChannelData(channelIndex).slice().reverse()
      ),
    } as any;
    (service as any).engine.reverseBuffer = jest.fn(
      (_source: AudioBuffer, _channelFactory: (channelIndex: number, src: AudioBuffer) => Float32Array) =>
        mockReversedBuffer
    );

    service.playStep(0, 1.0, 0.125);
    expect((service as any).engine.reverseBuffer).toHaveBeenCalledWith(
      mockBuffer,
      expect.any(Function)
    );
    expect(triggerSampler).toHaveBeenCalledWith(
      'track-classic',
      mockReversedBuffer,
      1.0,
      1.0,
      0,
      expect.any(Number),
      1,
      0,
      0,
      0,
      expect.any(Number),
      48000,
      2,
      true,
      0,
      [],
      'linear'
    );
  });

  it('plays a restored audio clip with a serialized clipStreamer stub from its cached buffer', () => {
    const triggerSampler = jest.fn();
    (service as any).engine.triggerSampler = triggerSampler;
    (service as any).engine.calculatePlaybackRate = jest.fn(() => 1);
    const buffer = {
      duration: 8,
      sampleRate: 48000,
      numberOfChannels: 2,
    } as AudioBuffer;
    const clipId = 'clip-restored-stub';
    service.stemAudioCache.set(clipId, buffer);
    service.tracks.set([
      {
        ...makeTrack(),
        id: 'restored-stream',
        type: 'audio',
        clips: [
          {
            id: clipId,
            name: 'Saved Stream',
            type: 'audio',
            start: 0,
            length: 4,
            audioRefId: clipId,
            // What JSON/IndexedDB leaves behind after saving a live streamer.
            clipStreamer: {
              sourceUrl: 'blob:https://dead/stream',
              compressed: { totalFrames: 384000, windowFrames: 1440000 },
            },
            clipOriginSeconds: 2,
            clipLengthSeconds: 4,
            clipSampleRate: 48000,
            clipChannels: 2,
          },
        ],
      },
    ] as any);

    expect(() => service.playStep(0, 0.5, 0.125)).not.toThrow();
    expect(triggerSampler).toHaveBeenCalledWith(
      'restored-stream',
      buffer,
      0.5,
      1,
      0,
      expect.any(Number),
      1,
      0,
      0,
      2,
      expect.any(Number),
      48000,
      2,
      true,
      0,
      [],
      'linear',
    );
  });

  it('resumes buffered and streamed clips at the seek position without retriggering on later ticks', () => {
    const triggerSampler = jest.fn();
    (service as any).engine.triggerSampler = triggerSampler;
    (service as any).engine.calculatePlaybackRate = jest.fn(() => 2);
    const buffer = { duration: 20 } as AudioBuffer;
    const streamer = { setPlayhead: jest.fn(), getResidentBuffer: jest.fn(), advancePlayhead: jest.fn() } as any;
    service.tracks.set([
      { ...makeTrack(), id: 'buffered', type: 'audio', clips: [{ id: 'a', type: 'audio', start: 1, length: 4, audioData: buffer, offset: 1, fadeIn: 2 }] },
      { ...makeTrack(), id: 'streamed', type: 'audio', clips: [{ id: 'b', type: 'audio', start: 1, length: 4, clipStreamer: streamer, clipOriginSeconds: 3, clipLengthSeconds: 8, clipSampleRate: 48000, clipChannels: 2 }] },
    ] as any);
    service.playStep(24, 5, 0.125, 24, true);
    expect(triggerSampler).toHaveBeenCalledTimes(2);
    expect(triggerSampler).toHaveBeenCalledWith('buffered', buffer, 5, 1, 0, 7, 2, 4, 0, 3, 7, 48000, 2, true, 1, [], 'linear');
    expect(triggerSampler).toHaveBeenCalledWith('streamed', streamer, 5, 1, 0, 7, 2, 0, 0, 5, 8, 48000, 2, true, 1, [], 'linear');
    expect(streamer.setPlayhead).toHaveBeenCalledWith(5 * 48000);
    triggerSampler.mockClear();
    service.playStep(25, 5.125, 0.125);
    expect(triggerSampler).not.toHaveBeenCalled();
  });

  it('applies clip-level gain to streamed clips exactly as to buffered clips', () => {
    // The offline bounce applies clipGain to every audio clip. Live playback
    // used to pass bare track gain for streamed clips, so a long imported take
    // with clipGain 0.5 played at full level but bounced at half.
    const triggerSampler = jest.fn();
    (service as any).engine.triggerSampler = triggerSampler;
    (service as any).engine.calculatePlaybackRate = jest.fn(() => 1);
    const setBaseFaderGain = (service as any).engine.setBaseFaderGain as jest.Mock;
    setBaseFaderGain.mockClear();

    const mockBuffer = {
      duration: 12,
      sampleRate: 48000,
      numberOfChannels: 1,
      getChannelData: jest.fn(() => new Float32Array(1)),
    } as any;
    const streamer = {
      setPlayhead: jest.fn(),
      getResidentBuffer: jest.fn(() => mockBuffer),
      advancePlayhead: jest.fn(),
      getSampleRate: jest.fn(() => 48000),
      getChannelCount: jest.fn(() => 1),
    } as any;

    service.addAudioTrack({
      id: 'streamed-gain',
      name: 'Long Take',
      color: '#0E7C7B',
      buffer: mockBuffer,
      offset: 0,
      clipStreamer: streamer,
      clipOriginSeconds: 0,
      clipLengthSeconds: 12,
      clipSampleRate: 48000,
      clipChannels: 1,
      clipGain: 0.5,
    });

    // The streamed clip must keep the clip gain the bounce will read.
    const streamedClip = (service.tracks().find((t) => t.id === 'streamed-gain')!
      .clips[0] as any);
    expect(streamedClip.clipGain).toBe(0.5);
    expect(streamedClip.reversed).toBeUndefined();

    service.playStep(0, 0.5, 0.125);
    // Track gain is applied once, on the fader, exactly like the bounce's
    // channel gain; the voice peak carries clip gain only.
    expect(setBaseFaderGain).toHaveBeenCalledWith('streamed-gain', 0.8);
    expect(triggerSampler).toHaveBeenCalledWith(
      'streamed-gain',
      streamer,
      0.5,
      0.5,
      0,
      expect.any(Number),
      1,
      0,
      0,
      0,
      12,
      48000,
      1,
      true,
      0,
      [],
      'linear'
    );

    triggerSampler.mockClear();
    service.addAudioTrack({
      id: 'buffered-gain',
      name: 'Short Take',
      color: '#E11D48',
      buffer: mockBuffer,
      offset: 0,
      clipStreamer: null,
      clipGain: 0.5,
    });
    service.playStep(0, 1.0, 0.125);
    // Same split as the streamed path above: fader = track gain, peak = clip
    // gain — so live level matches the 0.8 × 0.5 bounce.
    expect(setBaseFaderGain).toHaveBeenCalledWith('buffered-gain', 0.8);
    expect(triggerSampler).toHaveBeenCalledWith(
      'buffered-gain',
      mockBuffer,
      1.0,
      0.5,
      0,
      expect.any(Number),
      1,
      0,
      0,
      0,
      expect.any(Number),
      48000,
      2,
      true,
      0,
      [],
      'linear'
    );
  });

  it('plays an imported one-shot pad note through the sampler, not the synth', () => {
    const triggerSampler = jest.fn();
    (service as any).engine.triggerSampler = triggerSampler;
    const triggerAttack = (service as any).engine.triggerAttack as jest.Mock;
    triggerAttack.mockClear();
    const sample = { duration: 0.42, sampleRate: 48000 } as AudioBuffer;

    service.tracks.update((tracks) =>
      tracks.map((t) =>
        t.id === 'track-1'
          ? {
              ...t,
              notes: [
                {
                  id: 'n1',
                  step: 0,
                  midi: 36,
                  velocity: 0.75,
                  length: 1,
                  params: { sampleBuffer: sample },
                },
              ] as any,
            }
          : t
      )
    );

    service.playStep(0, 0, 0.125);

    expect(triggerSampler).toHaveBeenCalledWith(
      'track-1',
      sample,
      0,
      0.75,
      0,
      0.42,
      1, 0, 0, 0, 0, 48000, 2, true, 0, [],
    );
    expect(triggerAttack).not.toHaveBeenCalled();
  });

  it('resolves a restored one-shot by sample reference when the buffer was stripped from JSON', () => {
    const triggerSampler = jest.fn();
    (service as any).engine.triggerSampler = triggerSampler;
    const triggerAttack = (service as any).engine.triggerAttack as jest.Mock;
    triggerAttack.mockClear();
    const sample = { duration: 0.5, sampleRate: 48000 } as AudioBuffer;
    service.stemAudioCache.set('drum-sample-ref', sample);

    service.tracks.update((tracks) =>
      tracks.map((t) =>
        t.id === 'track-1'
          ? {
              ...t,
              notes: [
                {
                  id: 'n2',
                  step: 0,
                  midi: 36,
                  velocity: 0.8,
                  length: 1,
                  params: { sampleRefId: 'drum-sample-ref', sampleBuffer: {} },
                },
              ] as any,
            }
          : t
      )
    );

    service.playStep(0, 0, 0.125);

    expect(triggerSampler).toHaveBeenCalledWith(
      'track-1',
      sample,
      0,
      0.8,
      0,
      0.5,
      1, 0, 0, 0, 0, 48000, 2, true, 0, [],
    );
    expect(triggerAttack).not.toHaveBeenCalled();
    service.stemAudioCache.delete('drum-sample-ref');
  });

  it('applies track gain once, on the fader, for note voices too', () => {
    const triggerAttack = (service as any).engine.triggerAttack as jest.Mock;
    const setBaseFaderGain = (service as any).engine.setBaseFaderGain as jest.Mock;
    triggerAttack.mockClear();
    setBaseFaderGain.mockClear();

    service.tracks.update((tracks) =>
      tracks.map((t) =>
        t.id === 'track-1'
          ? {
              ...t,
              gain: 0.5,
              notes: [
                { id: 'n1', step: 0, midi: 60, velocity: 0.75, length: 1 },
              ] as any,
            }
          : t
      )
    );

    service.playStep(0, 0, 0.125);

    // The fader carries the track gain (the bounce's channel gain); folding it
    // into the voice peak as well squared the live level once a fader moved.
    expect(setBaseFaderGain).toHaveBeenCalledWith('track-1', 0.5);
    expect(triggerAttack).toHaveBeenCalledWith(
      'track-1',
      expect.any(Number),
      0,
      0.75,
      expect.any(Number),
      1.0,
      0,
      0,
      0,
      undefined
    );
  });
});

describe('MusicManagerService per-scene follow rules', () => {
  let service: MusicManagerService;

  const engineMock = {
    tempo: signal(120),
    visualStep: signal(0),
    setSongLengthSteps: jest.fn(),
    triggerAttack: jest.fn(),
    setBaseFaderGain: jest.fn(),
    stop: jest.fn(),
    onScheduleStep: undefined as any,
    setPlayMode: jest.fn(),
  };

  /** Two scene columns with material so follow has somewhere to go. */
  const sceneTrack = () => ({
    id: 'track-1',
    name: 'Keys',
    type: 'midi',
    instrumentId: 'grand-piano',
    muted: false,
    soloed: false,
    volume: 0.8,
    gain: 0.8,
    pan: 0,
    clips: [],
    notes: [],
    steps: new Array(64).fill(false),
    fxSlots: [],
    sendA: 0,
    sendB: 0,
    effects: [],
    activePatternSlotId: 'slot-0',
    patternSlots: [0, 1].map((index) => {
      const steps = new Array(64).fill(false);
      steps[0] = true;
      return {
        id: `slot-${index}`,
        name: `Scene ${index + 1}`,
        activeVersionId: `v${index}`,
        versions: [{ id: `v${index}`, steps, notes: [] }],
      };
    }),
  });

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MusicManagerService,
        HistoryService,
        { provide: AudioEngineService, useValue: engineMock },
        { provide: ProjectService, useValue: { currentProject: signal(null) } },
        { provide: PluginStoreService, useValue: { preload: jest.fn() } },
        { provide: InstrumentsService, useValue: { getPresets: () => [] } },
        { provide: StemSeparationService, useValue: {} },
        { provide: StudioRecordingEngineService, useValue: {} },
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        {
          provide: TakeManagerService,
          useValue: { getCompNotesForStepNow: () => [] },
        },
      ],
    });
    service = TestBed.inject(MusicManagerService);
    service.tracks.set([sceneTrack()]);
  });

  const advanceBars = (bars: number) => {
    for (let bar = 0; bar < bars; bar++) {
      (service as any).advanceSceneFollow(0);
    }
  };

  it('clamps an advance rule and clears it back to the global setting', () => {
    expect(service.setSceneFollowRule(1, { mode: 'advance', bars: 99 })).toEqual({
      mode: 'advance',
      bars: 32,
    });
    // Stored against the scene's identity, not its position.
    expect(service.sceneIdentity(1)).toBe('slot-1');
    expect(service.sceneFollowRules()).toEqual({
      'slot-1': { mode: 'advance', bars: 32 },
    });

    expect(service.setSceneFollowRule(1, null)).toBeNull();
    expect(service.sceneFollowRule(1)).toBeNull();
    expect(service.sceneFollowRules()).toEqual({});
  });

  it('defaults an advance rule to the global interval and drops bad input', () => {
    service.setSceneFollowBars(6);
    expect(service.setSceneFollowRule(0, { mode: 'advance' })).toEqual({
      mode: 'advance',
      bars: 6,
    });
    expect(service.setSceneFollowRule(-1, { mode: 'loop' })).toBeNull();
    expect(service.setSceneFollowRule(0.5, { mode: 'loop' })).toBeNull();
    // A column no channel owns is not a scene, so it cannot hold a rule.
    expect(service.sceneIdentity(4)).toBeNull();
    expect(service.setSceneFollowRule(4, { mode: 'loop' })).toBeNull();
  });

  it('keeps a rule on its scene when an earlier scene is deleted', () => {
    service.setSceneFollowRule(1, { mode: 'loop' });

    // Delete the first scene column on every channel: scene 2 shifts to 0.
    service.tracks.update((tracks) =>
      tracks.map((track) => ({
        ...track,
        patternSlots: track.patternSlots.slice(1),
      })),
    );

    expect(service.sceneIdentity(0)).toBe('slot-1');
    expect(service.sceneFollowRule(0)).toEqual({ mode: 'loop' });
    expect(service.sceneFollowRules()).toEqual({ 'slot-1': { mode: 'loop' } });
  });

  it('prunes rules whose scene no longer exists', () => {
    service.setSceneFollowRule(0, { mode: 'loop' });
    service.setSceneFollowRule(1, { mode: 'advance', bars: 2 });

    service.tracks.update((tracks) =>
      tracks.map((track) => ({
        ...track,
        patternSlots: track.patternSlots.slice(1),
      })),
    );
    service.pruneSceneFollowRules();

    expect(service.sceneFollowRules()).toEqual({
      'slot-1': { mode: 'advance', bars: 2 },
    });
  });

  it('holds a looping scene even while global follow is armed', () => {
    service.setSceneFollowRule(0, { mode: 'loop' });
    service.setSceneFollowEnabled(true);
    service.setSceneFollowBars(1);
    service.launchSceneColumn(0);

    advanceBars(4);

    expect(service.activeSceneColumn()).toBe(0);
    expect(service.sceneFollowEnabled()).toBe(true);
  });

  it('advances a scene on its own bar count while global follow is off', () => {
    service.setSceneFollowEnabled(false);
    service.setSceneFollowRule(0, { mode: 'advance', bars: 2 });
    service.launchSceneColumn(0);

    advanceBars(1);
    expect(service.activeSceneColumn()).toBe(0);

    advanceBars(1);
    expect(service.activeSceneColumn()).toBe(1);
  });

  it('keeps a rule on the last scene instead of disarming follow globally', () => {
    service.tracks.set([
      {
        ...sceneTrack(),
        patternSlots: [sceneTrack().patternSlots[0]],
      },
    ]);
    service.setSceneFollowRule(0, { mode: 'advance', bars: 1 });
    service.setSceneFollowEnabled(true);
    service.launchSceneColumn(0);

    advanceBars(2);

    expect(service.activeSceneColumn()).toBe(0);
    expect(service.sceneFollowEnabled()).toBe(true);
    expect(service.sceneFollowRule(0)).toEqual({ mode: 'advance', bars: 1 });
  });

  it('still disarms global follow when there is nowhere else to go', () => {
    service.tracks.set([
      {
        ...sceneTrack(),
        patternSlots: [sceneTrack().patternSlots[0]],
      },
    ]);
    service.setSceneFollowEnabled(true);
    service.setSceneFollowBars(1);
    service.launchSceneColumn(0);

    advanceBars(1);

    expect(service.sceneFollowEnabled()).toBe(false);
  });

  it('sanitises restored rules and migrates column-keyed bundles', () => {
    const saved = service.setSceneFollowRules({
      'slot-0': { mode: 'loop' },
      // Bundles saved before scene identity existed keyed rules by column.
      '1': { mode: 'advance', bars: 900 },
      'slot-9': { mode: 'advance', bars: 3 },
      '2': { mode: 'advance', bars: 3 },
      bad: { mode: 'loop' },
      'slot-0-bad': { mode: 'inherit' },
    });

    expect(saved).toEqual({
      'slot-0': { mode: 'loop' },
      'slot-1': { mode: 'advance', bars: 32 },
    });

    service.clearSceneFollowRules();
    expect(service.sceneFollowRules()).toEqual({});
  });

  it('drops scene rules when a new project replaces the set', () => {
    service.setSceneFollowRule(2, { mode: 'loop' });
    service.setSceneFollowBars(9);

    service.newProject(true);

    expect(service.sceneFollowRules()).toEqual({});
    expect(service.sceneFollowBars()).toBe(4);
  });

  it('duplicates a track with its notes and selects the copy', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      {
        ...source,
        notes: [{ id: 'n1', step: 0, midi: 60, length: 1, velocity: 100 }],
        clips: [],
      },
    ]);
    service.selectedTrackId.set('track-1');

    const copyId = service.duplicateTrack('track-1');
    const list = service.tracks();

    expect(list).toHaveLength(2);
    expect(copyId).not.toBe('track-1');
    expect(list[1].id).toBe(copyId);
    expect(list[1].name).toBe(source.name + ' copy');
    // Fresh note ids: the copy must not shadow the source's selection.
    expect(list[1].notes[0].id).not.toBe('n1');
    expect(list[1].notes[0].midi).toBe(60);
    expect(service.selectedTrackId()).toBe(copyId);

    // This describe's `history` fixture is not a real HistoryService, so drive
    // undo through the instance the service actually records into.
    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    expect(service.tracks()).toHaveLength(1);
    expect(service.selectedTrackId()).toBe('track-1');
  });


  it('pastes the clip clipboard onto another track as one undoable step', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      { ...source, id: 'track-a', notes: [], clips: [] },
      { ...source, id: 'track-b', notes: [], clips: [] },
    ]);
    service.addClipToTrack('track-a', { start: 2, length: 4, name: 'Verse' });
    service.addClipToTrack('track-a', { start: 6, length: 2, name: 'Fill' });

    const clips = service.tracks().find((t) => t.id === 'track-a')!.clips;
    service.copyClips(
      clips.map((c) => {
        const snapshot: Omit<typeof c, 'id'> & { id?: string } = { ...c };
        delete snapshot.id;
        return { clip: snapshot, sourceTrackId: 'track-a' };
      }),
    );

    const pastedIds = service.pasteClips('track-b', 8);
    const destination = service.tracks().find((t) => t.id === 'track-b')!;

    expect(pastedIds).toHaveLength(2);
    expect(destination.clips.map((c) => c.start).sort((a, b) => a - b)).toEqual([
      8, 12,
    ]);

    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    expect(
      service.tracks().find((t) => t.id === 'track-b')!.clips,
    ).toHaveLength(0);
  });

  it('ramps selected velocities by note time and pitch in one undoable step', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      {
        ...source,
        notes: [
          { id: 'late', step: 8, midi: 60, length: 1, velocity: 0.5 },
          { id: 'chord-low', step: 4, midi: 60, length: 1, velocity: 0.5 },
          { id: 'chord-high', step: 4, midi: 67, length: 1, velocity: 0.5 },
          { id: 'untouched', step: 2, midi: 72, length: 1, velocity: 0.5 },
        ],
        clips: [],
      },
    ]);

    expect(
      service.rampNoteVelocity(
        'track-1',
        ['late', 'chord-low', 'chord-high'],
        'up',
      ),
    ).toBe(true);

    const byId = new Map(service.tracks()[0].notes.map((n) => [n.id, n]));
    expect(byId.get('chord-low')!.velocity).toBe(0.3);
    expect(byId.get('chord-high')!.velocity).toBe(0.75);
    expect(byId.get('late')!.velocity).toBe(1.2);
    expect(byId.get('untouched')!.velocity).toBe(0.5);

    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    expect(
      service.tracks()[0].notes.every((n) => n.velocity === 0.5),
    ).toBe(true);

    expect(
      service.rampNoteVelocity(
        'track-1',
        ['late', 'chord-low', 'chord-high'],
        'down',
      ),
    ).toBe(true);
    const reversed = new Map(service.tracks()[0].notes.map((n) => [n.id, n]));
    expect(reversed.get('chord-low')!.velocity).toBe(1.2);
    expect(reversed.get('chord-high')!.velocity).toBe(0.75);
    expect(reversed.get('late')!.velocity).toBe(0.3);

    expect(service.rampNoteVelocity('track-1', ['late'], 'up')).toBe(false);
  });

  it('shapes the velocity ramp with the selected curve', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      {
        ...source,
        notes: [
          { id: 'a', step: 0, midi: 60, length: 1, velocity: 0.5 },
          { id: 'b', step: 4, midi: 60, length: 1, velocity: 0.5 },
          { id: 'c', step: 8, midi: 60, length: 1, velocity: 0.5 },
        ],
        clips: [],
      },
    ]);

    expect(
      service.rampNoteVelocity('track-1', ['a', 'b', 'c'], 'up', 's-curve'),
    ).toBe(true);
    const sCurve = service.tracks()[0].notes.map((n) => n.velocity);
    expect(sCurve).toEqual([0.3, 0.75, 1.2]);

    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    expect(
      service.rampNoteVelocity('track-1', ['a', 'b', 'c'], 'up', 'ease-in'),
    ).toBe(true);
    expect(service.tracks()[0].notes.map((n) => n.velocity)).toEqual([
      0.3, 0.52, 1.2,
    ]);
  });

  it('legato-joins chords to the next selected onset in one undoable step', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      {
        ...source,
        notes: [
          { id: 'chord-root', step: 0, midi: 60, length: 0.5, velocity: 0.8 },
          { id: 'chord-fifth', step: 0, midi: 67, length: 0.5, velocity: 0.8 },
          { id: 'middle', step: 4, midi: 64, length: 1, velocity: 0.8 },
          { id: 'last', step: 8, midi: 72, length: 2, velocity: 0.8 },
          { id: 'untouched', step: 2, midi: 55, length: 0.5, velocity: 0.8 },
        ],
        clips: [],
      },
    ]);
    const ids = ['chord-root', 'chord-fifth', 'middle', 'last'];

    expect(service.legatoNotes('track-1', ids)).toBe(true);

    const byId = new Map(service.tracks()[0].notes.map((n) => [n.id, n]));
    expect(byId.get('chord-root')!.length).toBe(4);
    expect(byId.get('chord-fifth')!.length).toBe(4);
    expect(byId.get('middle')!.length).toBe(4);
    expect(byId.get('last')!.length).toBe(2);
    expect(byId.get('untouched')!.length).toBe(0.5);

    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    const restored = new Map(service.tracks()[0].notes.map((n) => [n.id, n]));
    expect(restored.get('chord-root')!.length).toBe(0.5);
    expect(restored.get('middle')!.length).toBe(1);

    expect(
      service.legatoNotes('track-1', ['chord-root', 'chord-fifth']),
    ).toBe(false);
  });

  it('clips selected pitches to a scale with nearest-note correction and undo', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      {
        ...source,
        notes: [
          { id: 'in-scale', step: 0, midi: 60, length: 1, velocity: 0.8 },
          { id: 'c-sharp', step: 1, midi: 61, length: 1, velocity: 0.8 },
          { id: 'f-sharp', step: 2, midi: 66, length: 1, velocity: 0.8 },
          { id: 'a-sharp', step: 3, midi: 70, length: 1, velocity: 0.8 },
          { id: 'untouched', step: 4, midi: 61, length: 1, velocity: 0.8 },
        ],
        clips: [],
      },
    ]);
    const ids = ['in-scale', 'c-sharp', 'f-sharp', 'a-sharp'];
    const cMajor = [0, 2, 4, 5, 7, 9, 11];

    expect(service.clipNotesToScale('track-1', ids, cMajor)).toBe(true);

    const byId = new Map(service.tracks()[0].notes.map((n) => [n.id, n]));
    expect(byId.get('in-scale')!.midi).toBe(60);
    // Equal-distance candidates prefer the upward note (C# -> D).
    expect(byId.get('c-sharp')!.midi).toBe(62);
    expect(byId.get('f-sharp')!.midi).toBe(67);
    expect(byId.get('a-sharp')!.midi).toBe(71);
    expect(byId.get('untouched')!.midi).toBe(61);

    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    const restored = new Map(service.tracks()[0].notes.map((n) => [n.id, n]));
    expect(restored.get('c-sharp')!.midi).toBe(61);
    expect(restored.get('f-sharp')!.midi).toBe(66);

    expect(service.clipNotesToScale('track-1', ['in-scale'], cMajor)).toBe(false);
  });

  it('transposes selected notes by octave when the whole selection stays in range', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      {
        ...source,
        notes: [
          { id: 'low', step: 0, midi: 60, length: 1, velocity: 0.8 },
          { id: 'high', step: 4, midi: 72, length: 1, velocity: 0.8 },
          { id: 'top', step: 8, midi: 120, length: 1, velocity: 0.8 },
          { id: 'untouched', step: 12, midi: 40, length: 1, velocity: 0.8 },
        ],
        clips: [],
      },
    ]);

    expect(service.transposeNotes('track-1', ['low', 'high'], 12)).toBe(true);
    const byId = new Map(service.tracks()[0].notes.map((n) => [n.id, n]));
    expect(byId.get('low')!.midi).toBe(72);
    expect(byId.get('high')!.midi).toBe(84);
    expect(byId.get('untouched')!.midi).toBe(40);

    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    expect(
      service.tracks()[0].notes.find((n) => n.id === 'low')!.midi,
    ).toBe(60);

    expect(service.transposeNotes('track-1', ['top'], 12)).toBe(false);
    expect(
      service.tracks()[0].notes.find((n) => n.id === 'top')!.midi,
    ).toBe(120);
  });

  it('duplicates selected notes one bar later and returns the new ids', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      {
        ...source,
        notes: [
          { id: 'a', step: 2, midi: 64, length: 1, velocity: 0.8 },
          { id: 'untouched', step: 8, midi: 48, length: 1, velocity: 0.8 },
        ],
        clips: [],
      },
    ]);

    const ids = service.duplicateNotes('track-1', ['a'], 16);

    expect(ids).toHaveLength(1);
    const copy = service.tracks()[0].notes.find((n) => n.id === ids[0]);
    expect(copy?.step).toBe(18);
    expect(copy?.midi).toBe(64);
    expect(service.duplicateNotes('track-1', ['missing'], 16)).toEqual([]);

    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    expect(service.tracks()[0].notes).toHaveLength(2);
  });

  it('inverts selected pitches around the selection centre with undo', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      {
        ...source,
        notes: [
          { id: 'low', step: 0, midi: 60, length: 1, velocity: 0.8 },
          { id: 'middle', step: 4, midi: 64, length: 1, velocity: 0.6 },
          { id: 'high', step: 8, midi: 67, length: 1, velocity: 0.7 },
          { id: 'untouched', step: 12, midi: 50, length: 1, velocity: 0.8 },
        ],
        clips: [],
      },
    ]);

    expect(service.invertNotes('track-1', ['low', 'middle', 'high'])).toBe(true);
    const byId = new Map(service.tracks()[0].notes.map((n) => [n.id, n]));
    expect(byId.get('low')!.midi).toBe(67);
    expect(byId.get('middle')!.midi).toBe(63);
    expect(byId.get('high')!.midi).toBe(60);
    expect(byId.get('untouched')!.midi).toBe(50);
    expect(byId.get('middle')!.velocity).toBe(0.6);

    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    expect(
      service.tracks()[0].notes.find((n) => n.id === 'low')!.midi,
    ).toBe(60);

    expect(service.invertNotes('track-1', ['low'])).toBe(false);
  });

  it('mirrors selected timing across the selection span with undo', () => {
    const source = service.tracks()[0];
    service.tracks.set([
      {
        ...source,
        notes: [
          { id: 'a', step: 0, midi: 60, length: 2, velocity: 0.8 },
          { id: 'b', step: 4, midi: 64, length: 1, velocity: 0.6 },
          { id: 'c', step: 8, midi: 67, length: 2, velocity: 0.7 },
          { id: 'untouched', step: 2, midi: 50, length: 1, velocity: 0.8 },
        ],
        clips: [],
      },
    ]);

    expect(service.mirrorNotes('track-1', ['a', 'b', 'c'])).toBe(true);
    const byId = new Map(service.tracks()[0].notes.map((n) => [n.id, n]));
    expect(byId.get('a')!.step).toBe(8);
    expect(byId.get('b')!.step).toBe(5);
    expect(byId.get('c')!.step).toBe(0);
    expect(byId.get('a')!.length).toBe(2);
    expect(byId.get('b')!.midi).toBe(64);
    expect(byId.get('untouched')!.step).toBe(2);

    const recorder = (service as unknown as { history: { undo(): void } })
      .history;
    recorder.undo();
    expect(
      service.tracks()[0].notes.find((n) => n.id === 'a')!.step,
    ).toBe(0);

    expect(service.mirrorNotes('track-1', ['a'])).toBe(false);
  });

  describe('bulk note edits', () => {
    const seed = () => {
      service.tracks.update((ts) =>
        ts.map((track) => ({
          ...track,
          notes: [
            { id: 'n1', midi: 60, step: 0, length: 1, velocity: 0.8 },
            { id: 'n2', midi: 62, step: 1, length: 1, velocity: 0.8 },
            { id: 'n3', midi: 64, step: 2, length: 1, velocity: 0.8 },
            { id: 'n4', midi: 67, step: 3, length: 1, velocity: 0.8 },
          ],
        })) as any,
      );
    };
    const steps = () => service.tracks()[0].notes.map((n) => n.step);
    const velocities = () => service.tracks()[0].notes.map((n) => n.velocity);

    it('records humanize and strum as one undo step for the whole selection', () => {
      seed();
      const random = jest.spyOn(Math, 'random').mockReturnValue(0.9);
      try {
        service.humanizeTrack('track-1');
      } finally {
        random.mockRestore();
      }
      TestBed.inject(HistoryService).undo();
      expect(steps()).toEqual([0, 1, 2, 3]);

      service.strumTrack('track-1', ['n1', 'n2', 'n3', 'n4']);
      TestBed.inject(HistoryService).undo();
      expect(steps()).toEqual([0, 1, 2, 3]);
    });

    it('generates a scale-locked pattern inside the window and keeps notes outside it', () => {
      seed();
      service.tracks.set([{
        ...service.tracks()[0],
        notes: [{ id: 'keep', midi: 62, step: 20, length: 1, velocity: 0.8 }],
      } as any]);
      const values = [0.1, 0.2, 0.3, 0.4, 0.6, 0.7, 0.8, 0.9];
      let index = 0;
      const rng = () => values[index++ % values.length];
      const pitchClasses = [0, 2, 4, 5, 7, 9, 11];

      expect(
        service.randomizeTrack('track-1', {
          startStep: 0,
          steps: 16,
          grid: 2,
          density: 0.5,
          baseMidi: 60,
          pitchClasses,
          rng,
        }),
      ).toBe(true);

      const notes = service.tracks()[0].notes;
      const generated = notes.filter((n) => n.id.startsWith('rnd_'));
      expect(generated.length).toBeGreaterThan(0);
      expect(generated.every((n) => n.step >= 0 && n.step < 16)).toBe(true);
      expect(generated.every((n) => n.step % 2 === 0)).toBe(true);
      expect(generated.every((n) => pitchClasses.includes(n.midi % 12))).toBe(true);
      expect(generated.every((n) => n.midi >= 48 && n.midi <= 72)).toBe(true);
      expect(generated.every((n) => n.velocity >= 0.55 && n.velocity <= 0.95)).toBe(true);
      expect(notes.find((n) => n.id === 'keep')).toBeTruthy();

      TestBed.inject(HistoryService).undo();
      expect(service.tracks()[0].notes.map((n) => n.id)).toEqual(['keep']);
      TestBed.inject(HistoryService).redo();
      expect(service.tracks()[0].notes.some((n) => n.id.startsWith('rnd_'))).toBe(true);
    });

    it('places one note at the window start when randomisation picks no slots', () => {
      seed();
      service.randomizeTrack('track-1', {
        startStep: 16,
        steps: 16,
        grid: 4,
        density: 0.05,
        pitchClasses: [0, 4, 7],
        rng: () => 0.99,
      });
      const generated = service.tracks()[0].notes.filter((n) =>
        n.id.startsWith('rnd_'),
      );
      expect(generated).toHaveLength(1);
      expect(generated[0].step).toBe(16);
      expect([0, 4, 7]).toContain(generated[0].midi % 12);
    });

    it('repeats only the selected notes as one undo step', () => {
      seed();
      service.tracks.update((ts) =>
        ts.map((track) => ({
          ...track,
          notes: track.notes.map((n) =>
            n.id === 'n1' ? { ...n, length: 4 } : n,
          ),
        })) as any,
      );
      service.repeatTrack('track-1', ['n1'], 1);

      const notes = service.tracks()[0].notes;
      const repeated = notes.filter((n) => n.midi === 60);
      expect(repeated.map((n) => n.step)).toEqual([0, 1, 2, 3]);
      expect(repeated.every((n) => n.id.startsWith('rep_n1_'))).toBe(true);
      expect(repeated.every((n) => n.length === 0.9)).toBe(true);
      // Untouched notes keep their original timing and length.
      expect(notes.filter((n) => n.midi !== 60).map((n) => n.step)).toEqual([
        1, 2, 3,
      ]);

      TestBed.inject(HistoryService).undo();
      expect(steps()).toEqual([0, 1, 2, 3]);
      expect(
        service.tracks()[0].notes.find((n) => n.id === 'n1')?.length,
      ).toBe(4);
    });

    it('repeats at the requested rate and clamps invalid rates', () => {
      seed();
      service.tracks.update((ts) =>
        ts.map((track) => ({
          ...track,
          notes: track.notes.map((n) =>
            n.id === 'n2' ? { ...n, length: 4 } : n,
          ),
        })) as any,
      );
      service.repeatTrack('track-1', ['n2'], 2);

      const repeated = service.tracks()[0].notes.filter((n) => n.midi === 62);
      expect(repeated.map((n) => n.step)).toEqual([1, 3]);
      expect(repeated.every((n) => n.length === 2 * 0.9)).toBe(true);
      TestBed.inject(HistoryService).undo();

      service.repeatTrack('track-1', ['n2'], 0);
      const fallback = service.tracks()[0].notes.filter((n) => n.midi === 62);
      expect(fallback.map((n) => n.step)).toEqual([1, 2, 3, 4]);
    });

    it('keeps a note shorter than the repeat interval at its own length', () => {
      seed();
      service.tracks.update((ts) =>
        ts.map((track) => ({
          ...track,
          notes: [
            { id: 'short', midi: 60, step: 4, length: 0.1, velocity: 0.8 },
            { id: 'other', midi: 64, step: 6, length: 1, velocity: 0.8 },
          ],
        })) as any,
      );

      service.repeatTrack('track-1', ['short'], 1);

      const repeated = service.tracks()[0].notes.filter((n) => n.midi === 60);
      expect(repeated).toHaveLength(1);
      expect(repeated[0].step).toBe(4);
      expect(repeated[0].length).toBeCloseTo(0.1, 6);
      expect(service.tracks()[0].notes.find((n) => n.id === 'other')).toEqual({
        id: 'other',
        midi: 64,
        step: 6,
        length: 1,
        velocity: 0.8,
      });
    });

    it('writes many notes in one step and coalesces a drag', () => {
      seed();
      const updates = ['n1', 'n2', 'n3'].map((id) => ({
        id,
        patch: { velocity: 0.5 },
      }));
      service.updateNotes('track-1', updates, 'Set Velocity', 'velocity:track-1');

      service.updateNotes(
        'track-1',
        updates.map((u) => ({ id: u.id, patch: { velocity: 0.6 } })),
        'Set Velocity',
        'velocity:track-1',
      );
      expect(velocities()).toEqual([0.6, 0.6, 0.6, 0.8]);

      TestBed.inject(HistoryService).undo();
      expect(velocities()).toEqual([0.8, 0.8, 0.8, 0.8]);
    });
  });
});

describe('MusicManagerService chord stamp objects', () => {
  let service: MusicManagerService;
  let history: HistoryService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MusicManagerService,
        HistoryService,
        { provide: AudioEngineService, useValue: { tempo: signal(120), visualStep: signal(0) } },
        { provide: ProjectService, useValue: { currentProject: signal(null) } },
        { provide: PluginStoreService, useValue: { preload: jest.fn() } },
        { provide: InstrumentsService, useValue: { getPresets: () => [] } },
        { provide: StemSeparationService, useValue: {} },
        { provide: StudioRecordingEngineService, useValue: {} },
        { provide: LoggingService, useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } },
        { provide: TakeManagerService, useValue: { getCompNotesForStepNow: () => [] } },
      ],
    });
    service = TestBed.inject(MusicManagerService);
    history = TestBed.inject(HistoryService);
    service.tracks.set([
      {
        id: 'track-1',
        name: 'Keys',
        type: 'midi',
        instrumentId: 'grand-piano',
        muted: false,
        soloed: false,
        volume: 0.8,
        gain: 0.8,
        pan: 0,
        clips: [],
        notes: [],
        chordStamps: [],
        steps: new Array(64).fill(false),
        fxSlots: [],
        sendA: 0,
        sendB: 0,
        effects: [],
        patternSlots: [],
        activePatternSlotId: null,
      } as any,
    ]);
  });

  it('stores a chord object and tags each played note with its chordId', () => {
    const chordId = service.applyChordStamp('track-1', 60, 4, 'major', 2, 0.9);
    expect(chordId).toBeTruthy();
    const track = service.tracks()[0];
    expect(track.chordStamps).toEqual([
      { id: chordId, rootMidi: 60, step: 4, length: 2, quality: 'major', velocity: 0.9 },
    ]);
    expect(track.notes.map((n) => n.midi)).toEqual([60, 64, 67]);
    expect(track.notes.every((n) => n.chordId === chordId)).toBe(true);
    expect(track.notes.every((n) => n.step === 4 && n.length === 2)).toBe(true);
  });

  it('re-voices a stamped chord in place and restores it on undo', () => {
    const chordId = service.applyChordStamp('track-1', 60, 0, 'major')!;
    expect(service.updateChordStampQuality('track-1', chordId, 'min7')).toBe(true);
    let track = service.tracks()[0];
    expect(track.chordStamps?.[0].quality).toBe('min7');
    expect(track.notes.map((n) => n.midi)).toEqual([60, 63, 67, 70]);
    expect(track.notes.every((n) => n.chordId === chordId && n.step === 0)).toBe(true);

    history.undo();
    track = service.tracks()[0];
    expect(track.chordStamps?.[0].quality).toBe('major');
    expect(track.notes.map((n) => n.midi)).toEqual([60, 64, 67]);

    history.redo();
    expect(service.tracks()[0].notes.map((n) => n.midi)).toEqual([60, 63, 67, 70]);
  });

  it('ignores an unknown chord quality and leaves the notes unchanged', () => {
    const chordId = service.applyChordStamp('track-1', 60, 0, 'major')!;
    expect(service.updateChordStampQuality('track-1', chordId, 'nope')).toBe(false);
    expect(service.tracks()[0].notes.map((n) => n.midi)).toEqual([60, 64, 67]);
  });

  it('cleans the chord object when all of its notes are deleted, and undo restores both', () => {
    const chordId = service.applyChordStamp('track-1', 60, 0, 'major')!;
    const ids = service.tracks()[0].notes.map((n) => n.id);
    expect(service.tracks()[0].notes.every((n) => n.chordId === chordId)).toBe(true);

    service.removeNotes('track-1', ids);
    expect(service.tracks()[0].notes).toEqual([]);
    expect(service.tracks()[0].chordStamps).toEqual([]);

    history.undo();
    expect(service.tracks()[0].notes.map((n) => n.midi)).toEqual([60, 64, 67]);
    expect(service.tracks()[0].notes.every((n) => n.chordId === chordId)).toBe(true);
    expect(service.tracks()[0].chordStamps?.[0].id).toBe(chordId);
    history.redo();
    expect(service.tracks()[0].chordStamps).toEqual([]);
  });

  it('cleans orphaned chord objects when notes are replaced or a pattern lane is cleared', () => {
    const chordId = service.applyChordStamp('track-1', 60, 0, 'major')!;
    service.replaceTrackNotes('track-1', [], 'Clear notes');
    expect(service.tracks()[0].chordStamps).toEqual([]);
    expect(service.tracks()[0].notes).toEqual([]);
    history.undo();
    expect(service.tracks()[0].chordStamps?.[0].id).toBe(chordId);

    service.clearPatternLane('track-1');
    expect(service.tracks()[0].chordStamps).toEqual([]);
  });

  it('strips stale chordId tags from incoming notes whose chord object is gone', () => {
    service.replaceTrackNotes(
      'track-1',
      [{ id: 'stale', midi: 60, step: 0, length: 1, velocity: 0.8, chordId: 'missing' }],
      'Import stale note',
    );
    expect(service.tracks()[0].notes[0].chordId).toBeUndefined();
    expect(service.tracks()[0].chordStamps).toEqual([]);
  });

  it('keeps voicing when a themed chord changes quality', () => {
    const chordId = service.applyChordStamp('track-1', 60, 0, 'maj', 4, 0.9, 'open')!;
    expect(service.tracks()[0].notes.map((n) => n.midi)).toEqual([60, 76, 67]);
    service.updateChordStampQuality('track-1', chordId, 'min7');
    const track = service.tracks()[0];
    expect(track.chordStamps?.[0].voicing).toBe('open');
    // Open voicing lifts the inner tones: root, +12 third, +12 fifth, last.
    expect(track.notes.map((n) => n.midi)).toEqual([60, 75, 79, 70]);
  });
});

describe('MusicManagerService slide glide + pad tune', () => {
  let service: MusicManagerService;
  const engineMock = {
    tempo: signal(120),
    visualStep: signal(0),
    setSongLengthSteps: jest.fn(),
    triggerAttack: jest.fn(),
    setBaseFaderGain: jest.fn(),
    updateTrack: jest.fn(),
    stop: jest.fn(),
    onScheduleStep: undefined as any,
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MusicManagerService,
        HistoryService,
        { provide: AudioEngineService, useValue: engineMock },
        { provide: ProjectService, useValue: { currentProject: signal(null) } },
        { provide: PluginStoreService, useValue: { preload: jest.fn() } },
        { provide: InstrumentsService, useValue: { getPresets: () => [] } },
        { provide: StemSeparationService, useValue: {} },
        { provide: StudioRecordingEngineService, useValue: {} },
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        {
          provide: TakeManagerService,
          useValue: { getCompNotesForStepNow: () => [] },
        },
      ],
    });
    service = TestBed.inject(MusicManagerService);
    service.tracks.set([
      {
        id: 'track-1',
        name: 'Bass',
        type: 'midi',
        instrumentId: 'slide-808-sub',
        muted: false,
        soloed: false,
        volume: 0.8,
        gain: 0.8,
        pan: 0,
        clips: [],
        notes: [],
        steps: new Array(64).fill(false),
        fxSlots: [],
        sendA: 0,
        sendB: 0,
        effects: [],
        patternSlots: [],
        activePatternSlotId: null,
      } as any,
    ]);
    engineMock.triggerAttack.mockClear();
  });

  it('starts a slide note at the un-bent pitch so the glide is audible', () => {
    const track = service.tracks()[0];
    track.notes = [
      { id: 'slide', midi: 45, step: 0, length: 4, velocity: 0.8, isSlide: true, pitchBend: 7 },
    ];
    service.tracks.set([...service.tracks()]);
    service.playStep(0, 1, 0.25);

    const call = engineMock.triggerAttack.mock.calls.find((entry) => entry[0] === track.id)!;
    expect(call[1]).toBeCloseTo(110, 5);
    expect(call[9].glideTo).toBeCloseTo(110 * Math.pow(2, 7 / 12), 4);
    expect(call[9].glideTo).toBeGreaterThan(call[1]);
  });

  it('shifts a tuned note by the per-pad tune in semitones', () => {
    const track = service.tracks()[0];
    track.notes = [
      { id: 'tuned', midi: 36, step: 0, length: 1, velocity: 0.8, params: { tune: 12 } },
    ];
    service.tracks.set([...service.tracks()]);
    service.playStep(0, 1, 0.25);

    const call = engineMock.triggerAttack.mock.calls.find((entry) => entry[0] === track.id)!;
    expect(call[1]).toBeCloseTo(65.406 * 2, 2);
    expect(call[9]?.glideTo).toBeUndefined();
  });

  it('glides a tuned slide from the tuned base to the tuned target', () => {
    const track = service.tracks()[0];
    track.notes = [
      { id: 'slide-tuned', midi: 45, step: 0, length: 4, velocity: 0.8, isSlide: true, pitchBend: 12, params: { tune: -12 } },
    ];
    service.tracks.set([...service.tracks()]);
    service.playStep(0, 1, 0.25);

    const call = engineMock.triggerAttack.mock.calls.find((entry) => entry[0] === track.id)!;
    expect(call[1]).toBeCloseTo(55, 4);
    expect(call[9].glideTo).toBeCloseTo(110, 4);
  });
});

describe('MusicManagerService track freeze processing', () => {
  const getTrackEffectsRack = jest.fn(() => ({
    inserts: [],
    addInsert: jest.fn(),
    removeInsert: jest.fn(),
    moveInsert: jest.fn(),
    toggleInsert: jest.fn(),
  }));
  const engineMock = {
    tempo: signal(120),
    visualStep: signal(0),
    setSongLengthSteps: jest.fn(),
    triggerAttack: jest.fn(),
    setBaseFaderGain: jest.fn(),
    updateTrack: jest.fn(),
    setTrackAbMatchGainDb: jest.fn(),
    installTrackPluginInsert: jest.fn(),
    releaseTrackPluginInsert: jest.fn(),
    removeTrackRouting: jest.fn(),
    setTrackBus: jest.fn(),
    meterAtStep: jest.fn(() => ({ beats: 4, unit: 4 })),
    ctx: {
      decodeAudioData: jest.fn().mockResolvedValue({ duration: 2 } as AudioBuffer),
    },
    getTrackEffectsRack,
  };
  const bounceTrack = jest.fn().mockResolvedValue({
    blob: { arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(8)) },
  });

  let service: MusicManagerService;

  beforeEach(() => {
    jest.clearAllMocks();
    bounceTrack.mockResolvedValue({
      blob: { arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(8)) },
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        MusicManagerService,
        HistoryService,
        { provide: AudioEngineService, useValue: engineMock },
        {
          provide: OfflineBounceService,
          useValue: { isBouncing: () => false, bounceTrack },
        },
        { provide: ProjectService, useValue: { currentProject: signal(null) } },
        { provide: PluginStoreService, useValue: { preload: jest.fn() } },
        { provide: InstrumentsService, useValue: { getPresets: () => [] } },
        { provide: StemSeparationService, useValue: {} },
        { provide: StudioRecordingEngineService, useValue: {} },
        {
          provide: LoggingService,
          useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        },
        {
          provide: TakeManagerService,
          useValue: { getCompNotesForStepNow: () => [] },
        },
      ],
    });
    service = TestBed.inject(MusicManagerService);
    service.tracks.set([
      {
        id: 'track-1',
        name: 'Lead',
        type: 'midi',
        instrumentId: 'subtractive-elite',
        muted: false,
        soloed: false,
        volume: 0.8,
        gain: 0.5,
        pan: 0.2,
        clips: [],
        notes: [{ id: 'n1', midi: 60, step: 0, length: 2, velocity: 0.8 }],
        steps: new Array(64).fill(false),
        fxSlots: [{ id: 'fx1', type: 'EQ', params: {}, enabled: true }],
        pluginIds: ['smuve.saturation.v2'],
        sendA: 0.3,
        sendB: 0,
        activePatternSlotId: 'slot-0',
      } as any,
    ]);
  });

  it('freezes with a pre-channel render and clears the baked rack from the live channel', async () => {
    await expect(service.freezeTrack('track-1')).resolves.toBe(true);

    expect(bounceTrack).toHaveBeenCalledWith(
      'track-1',
      'wav-32-float',
      1.0,
      { preChannel: true },
    );
    const engine = (service as any).engine;
    const frozen = service.tracks().find((track) => track.id === 'track-1')!;
    expect(frozen.fxSlots).toEqual([]);
    expect(frozen.pluginIds).toEqual([]);
    expect(frozen.frozenBackup?.fxSlots).toHaveLength(1);
    expect(frozen.frozenBackup?.pluginIds).toEqual(['smuve.saturation.v2']);
    expect(frozen.sendA).toBe(0.3);
    expect(frozen.gain).toBe(0.5);
    // The live rack and plugin insert were re-synced so the baked chain cannot
    // process again on frozen playback.
    expect(getTrackEffectsRack).toHaveBeenCalledWith('track-1');
    expect(engine.installTrackPluginInsert).toHaveBeenLastCalledWith(
      'track-1',
      [],
      expect.any(Function),
    );

    const callsAfterFreeze = getTrackEffectsRack.mock.calls.length;
    expect(service.unfreezeTrack('track-1')).toBe(true);
    const thawed = service.tracks().find((track) => track.id === 'track-1')!;
    expect(thawed.fxSlots).toHaveLength(1);
    expect(thawed.pluginIds).toEqual(['smuve.saturation.v2']);
    expect(engine.installTrackPluginInsert).toHaveBeenLastCalledWith(
      'track-1',
      ['smuve.saturation.v2'],
      expect.any(Function),
    );
    expect(getTrackEffectsRack.mock.calls.length).toBeGreaterThan(
      callsAfterFreeze,
    );
  });
});
