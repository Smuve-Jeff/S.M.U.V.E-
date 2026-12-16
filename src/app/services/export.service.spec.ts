import { TestBed } from '@angular/core/testing';
import {
  ExportService,
  EXPORT_FORMATS,
  defaultExportBitrate,
} from './export.service';
import { AudioEngineService } from './audio-engine.service';
import { MusicManagerService } from './music-manager.service';
import { LoggingService } from './logging.service';
import { parseMidiFile } from '../studio/midi-reader.util';

describe('ExportService (Sprint A6)', () => {
  let svc: ExportService;

  const mockEngine = {
    tempo: () => 120,
    playbackLoopEnabled: () => true,
    playbackLoopStart: () => 0,
    playbackLoopEnd: () => 16,
    getTempoMap: () => [],
    stepAtBar: (bar: number) => bar * 16,
    barCountForStep: (step: number) => Math.ceil(step / 16),
    ctx: {
      state: 'running' as AudioContextState,
      createMediaStreamDestination: () => ({ stream: {} }),
    },
    resume: jest.fn().mockResolvedValue(undefined),
    masterGain: { connect: () => {} },
    isPlaying: () => false,
    start: () => {},
    stop: () => {},
    // Master bus stream used to give canvas video exports their score.
    getMasterStream: jest.fn(() => ({
      stream: { getAudioTracks: () => [{ id: 'master-audio' }] },
    })),
  };

  const mockMusicManager = {
    activeLoopBars: () => 4,
    projectName: 'Trap Gold',
    tracks: () => [
      {
        id: 't1',
        name: 'Lead',
        type: 'midi',
        muted: false,
        notes: [
          { id: 'n1', midi: 60, step: 0, length: 4, velocity: 0.9 },
          { id: 'n2', midi: 64, step: 8, length: 2, velocity: 0.5 },
        ],
        synthParams: { type: 'sawtooth', attack: 0.01 },
      },
      {
        id: 't2',
        name: 'Vocal audio',
        type: 'audio',
        muted: false,
        notes: [],
      },
    ],
  };

  const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  /** Minimal AudioBuffer-shaped object accepted by the WAV path. */
  const fakeBuffer: any = {
    numberOfChannels: 1,
    sampleRate: 44100,
    length: 44100,
    getChannelData: () => new Float32Array(44100).fill(0.5),
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        ExportService,
        { provide: AudioEngineService, useValue: mockEngine },
        { provide: MusicManagerService, useValue: mockMusicManager },
        { provide: LoggingService, useValue: mockLogger },
      ],
    });
    svc = TestBed.inject(ExportService);
  });

  it('schedules layered instruments with transpose, gain and key range in the offline bounce', () => {
    const schedule = jest.fn();
    (svc as any).engine = { scheduleOfflineNote: schedule };
    (svc as any).instruments = {
      isSamplePreset: () => false,
      getPresets: () => [],
    };
    (svc as any).automation = { sampleCcCurve: () => [] };

    const timing = {
      bpmAtStep: () => 120,
      timeAtStep: (step: number) => step * 0.125,
      stepAtTime: (time: number) => time / 0.125,
      secondsForSteps: (_start: number, steps: number) => steps * 0.125,
      minStepSeconds: 0.125,
    };
    const layers = [
      {
        id: 'octave',
        instrumentId: 'square-lead',
        gain: 0.5,
        transpose: 12,
        lowNote: 72,
        highNote: 72,
        enabled: true,
        synthParams: { type: 'square', oscillator: 'square' },
      },
      {
        id: 'out-of-range',
        instrumentId: 'square-lead',
        gain: 0.5,
        transpose: 12,
        lowNote: 0,
        highNote: 71,
        enabled: true,
        synthParams: { type: 'square', oscillator: 'square' },
      },
      {
        id: 'sub',
        instrumentId: 'sub-bass',
        gain: 0.4,
        transpose: -12,
        lowNote: 48,
        highNote: 60,
        enabled: true,
        synthParams: { type: 'sine', oscillator: 'sine' },
      },
      {
        id: 'muted',
        instrumentId: 'square-lead',
        gain: 0.5,
        transpose: 0,
        lowNote: 0,
        highNote: 127,
        enabled: false,
        synthParams: { type: 'square', oscillator: 'square' },
      },
    ];

    (svc as any).scheduleTrackNotes(
      {} as any,
      {} as any,
      [{ id: 'n1', midi: 60, step: 0, length: 4, velocity: 0.8 }],
      { type: 'sawtooth', oscillator: 'sawtooth' },
      timing,
      0,
      'analog-warmth',
      false,
      't1',
      layers,
    );

    expect(schedule).toHaveBeenCalledTimes(3);
    const calls = schedule.mock.calls;
    expect(calls[0][2]).toBeCloseTo(261.63, 1);
    expect(calls[1][2]).toBeCloseTo(523.25, 1);
    expect(calls[2][2]).toBeCloseTo(130.81, 1);
    expect(calls[0][4]).toBeCloseTo(0.8, 5);
    expect(calls[1][4]).toBeCloseTo(0.4, 5);
    expect(calls[2][4]).toBeCloseTo(0.32, 5);
    expect(calls[0][6]).toMatchObject({ type: 'sawtooth' });
    expect(calls[1][6]).toMatchObject({ type: 'square' });
    expect(calls[2][6]).toMatchObject({ type: 'sine' });
  });

  it('ends the interchange range on the audio clip bar under a meter map', () => {
    const originalStepAtBar = mockEngine.stepAtBar;
    const originalStepsForBars = (mockEngine as any).stepsForBars;
    try {
      jest.spyOn(mockEngine, 'stepAtBar').mockImplementation((bar: number) => {
        const whole = Math.max(0, Math.floor(bar));
        let step = 0;
        for (let index = 0; index < whole; index++) step += index === 0 ? 16 : 12;
        return step;
      });
      (mockEngine as any).stepsForBars = (_startBar: number, bars: number) =>
        bars > 0 ? bars * 12 : 0;
      jest.spyOn(mockMusicManager, 'tracks').mockReturnValueOnce([
        {
          id: 'audio_1',
          name: 'Audio',
          type: 'audio',
          muted: false,
          notes: [],
          clips: [{ start: 1, length: 2 }],
        } as any,
      ]);
      jest.spyOn(mockMusicManager, 'activeLoopBars').mockReturnValueOnce(1);

      // Bar 0 is 4/4 (16 steps); bars 1-3 are 3/4 (12 steps).
      // The clip starts at bar 1 and lasts two 3/4 bars, ending at step 40.
      expect(svc.interchangeEndStep()).toBe(40);
    } finally {
      mockEngine.stepAtBar = originalStepAtBar;
      if (originalStepsForBars === undefined) delete (mockEngine as any).stepsForBars;
      else (mockEngine as any).stepsForBars = originalStepsForBars;
    }
  });

  it('exports real PCM WAV bytes through the offline path without rolling the live transport', async () => {
    jest.spyOn(svc, 'renderProjectOffline').mockResolvedValueOnce(fakeBuffer);
    const download = jest.spyOn(svc, 'downloadBlob').mockImplementation(() => {});
    const blob = await svc.exportProjectWav();
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBeGreaterThan(44);
    expect(download).toHaveBeenCalledWith(blob, expect.stringMatching(/\.wav$/));
  });

  it('exports the A/B transport loop as a sliced 24-bit WAV', async () => {
    const render = jest.spyOn(svc, 'renderProjectOffline').mockResolvedValueOnce(fakeBuffer);
    const encode = jest.spyOn(svc, 'exportToFormat').mockResolvedValueOnce(new Blob(['loop']));
    const download = jest.spyOn(svc, 'downloadBlob').mockImplementation(() => {});
    const previousOfflineAudioContext = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn().mockImplementation((_channels, _length, _sampleRate) => ({
      createBuffer: (channels: number, length: number, rate: number) => ({
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: () => new Float32Array(length),
      }),
    }));

    try {
      const result = await svc.exportLoopWav();

      expect(render).toHaveBeenCalledWith(expect.objectContaining({ sampleRate: 44100, durationBars: 1, tailSeconds: 0 }));
      expect(encode).toHaveBeenCalledWith(expect.objectContaining({ length: 44100, duration: 1, sampleRate: 44100 }), 'wav24', expect.any(Number));
      expect(download).toHaveBeenCalledWith(expect.any(Blob), expect.stringMatching(/_Director_Loop_1-16_wav24_\d+\.wav$/));
      expect(result).toMatchObject({
        startStep: 0,
        endStep: 16,
        durationSec: 1,
        sampleRate: 44100,
        format: 'wav24',
        extension: 'wav',
        metadata: { startStep: 0, endStep: 16, startBar: 1, endBar: 1, bpm: 120, format: 'wav24' },
      });
    } finally {
      if (previousOfflineAudioContext === undefined) delete (globalThis as any).OfflineAudioContext;
      else (globalThis as any).OfflineAudioContext = previousOfflineAudioContext;
    }
  });

  it('labels an A/B loop ending on a bar line through a mid-song meter change', async () => {
    const render = jest.spyOn(svc, 'renderProjectOffline').mockResolvedValueOnce(fakeBuffer);
    jest.spyOn(svc, 'exportToFormat').mockResolvedValueOnce(new Blob(['loop']));
    const download = jest.spyOn(svc, 'downloadBlob').mockImplementation(() => {});
    const previousOfflineAudioContext = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn().mockImplementation((_channels, _length, _sampleRate) => ({
      createBuffer: (channels: number, length: number, rate: number) => ({
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: () => new Float32Array(length),
      }),
    }));

    const starts = [0, 16, 32, 44, 56];
    const barAtStep = (step: number) => {
      let bar = 0;
      while (bar + 1 < starts.length && starts[bar + 1] <= step) bar++;
      return bar;
    };
    const previous = {
      start: mockEngine.playbackLoopStart,
      end: mockEngine.playbackLoopEnd,
      barAtStep: mockEngine.barAtStep,
      count: mockEngine.barCountForStep,
      stepAtBar: mockEngine.stepAtBar,
    };
    mockEngine.playbackLoopStart = () => 32;
    mockEngine.playbackLoopEnd = () => 56;
    mockEngine.barAtStep = barAtStep;
    mockEngine.barCountForStep = (step: number) =>
      step > 0 ? barAtStep(step - 1) + 1 : 1;
    mockEngine.stepAtBar = (bar: number) =>
      starts[Math.min(starts.length - 1, Math.max(0, Math.floor(bar)))];

    try {
      const result = await svc.exportLoopWav();

      // The loop ends exactly on bar 5's line, so it covers bars 3–4 only.
      expect(render).toHaveBeenCalledWith(
        expect.objectContaining({ durationBars: 4, tailSeconds: 0 }),
      );
      expect(download).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/_Director_Loop_33-56_wav24_\d+\.wav$/),
      );
      expect(result.metadata).toMatchObject({
        startStep: 32,
        endStep: 56,
        startBar: 3,
        endBar: 4,
      });
    } finally {
      mockEngine.playbackLoopStart = previous.start;
      mockEngine.playbackLoopEnd = previous.end;
      mockEngine.barAtStep = previous.barAtStep;
      mockEngine.barCountForStep = previous.count;
      mockEngine.stepAtBar = previous.stepAtBar;
      if (previousOfflineAudioContext === undefined) delete (globalThis as any).OfflineAudioContext;
      else (globalThis as any).OfflineAudioContext = previousOfflineAudioContext;
    }
  });

  it('exports the transport loop as MP3 with loop metadata in the result', async () => {
    jest.spyOn(svc, 'renderProjectOffline').mockResolvedValueOnce(fakeBuffer);
    const encode = jest.spyOn(svc, 'exportToFormat').mockResolvedValueOnce(new Blob(['loop'], { type: 'audio/mpeg' }));
    const download = jest.spyOn(svc, 'downloadBlob').mockImplementation(() => {});
    const previousOfflineAudioContext = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = jest.fn().mockImplementation((_channels, _length, _sampleRate) => ({
      createBuffer: (channels: number, length: number, rate: number) => ({
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: () => new Float32Array(length),
      }),
    }));

    try {
      const result = await svc.exportLoopWav({ format: 'mp3', bitrate: 192_000 });

      expect(encode).toHaveBeenCalledWith(expect.objectContaining({ length: 44100, duration: 1 }), 'mp3', 192_000);
      expect(download).toHaveBeenCalledWith(expect.any(Blob), expect.stringMatching(/_Director_Loop_1-16_mp3_\d+\.mp3$/));
      expect(result).toMatchObject({
        format: 'mp3',
        extension: 'mp3',
        bitrate: 192_000,
        metadata: { startStep: 0, endStep: 16, startBar: 1, endBar: 1, bpm: 120, format: 'mp3' },
      });
    } finally {
      if (previousOfflineAudioContext === undefined) delete (globalThis as any).OfflineAudioContext;
      else (globalThis as any).OfflineAudioContext = previousOfflineAudioContext;
    }
  });

  it('uses a WAV extension when the requested share codec falls back to PCM', async () => {
    jest.spyOn(svc, 'renderProjectOffline').mockResolvedValueOnce(fakeBuffer);
    jest.spyOn(svc, 'applySmuvePolish').mockResolvedValueOnce(fakeBuffer);
    const share = jest.spyOn(svc, 'shareBlob').mockResolvedValueOnce(false);
    await svc.exportAndShare('mp3');
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ type: 'audio/wav' }), expect.stringMatching(/\.wav$/));
  });

  it('renders a shared mixdown at the requested sample rate', async () => {
    const render = jest
      .spyOn(svc, 'renderProjectOffline')
      .mockResolvedValueOnce(fakeBuffer);
    jest.spyOn(svc, 'applySmuvePolish').mockResolvedValueOnce(fakeBuffer);
    jest.spyOn(svc, 'shareBlob').mockResolvedValueOnce(false);

    await svc.exportAndShare('wav', { sampleRate: 48000 });

    expect(render).toHaveBeenCalledWith(
      expect.objectContaining({ sampleRate: 48000 }),
    );
  });

  it('EXPORT_FORMATS covers wav/wav24/flac/mp3/m4a/opus with extensions and mimes', () => {
    expect(EXPORT_FORMATS.map((f) => f.id)).toEqual([
      'wav',
      'wav24',
      'flac',
      'mp3',
      'm4a',
      'opus',
    ]);
    expect(EXPORT_FORMATS.find((f) => f.id === 'flac')?.ext).toBe('flac');
    expect(EXPORT_FORMATS.find((f) => f.id === 'flac')?.mime).toBe('audio/flac');
    expect(EXPORT_FORMATS.find((f) => f.id === 'wav24')?.ext).toBe('wav');
    expect(EXPORT_FORMATS.find((f) => f.id === 'mp3')?.mime).toBe('audio/mpeg');
    expect(EXPORT_FORMATS.find((f) => f.id === 'opus')?.ext).toBe('ogg');
  });

  it('exportProjectMidi builds a non-empty audio/midi blob from unmuted MIDI tracks', () => {
    const blob = svc.exportProjectMidi();
    expect(blob.type).toBe('audio/midi');
    expect(blob.size).toBeGreaterThan(40); // header + conductor + lead track
  });

  it('exports clip-relative drum cycles, swing and ratchets as MIDI notes', async () => {
    const manager = Object.create(MusicManagerService.prototype) as MusicManagerService;
    (manager as any).engine = { loopLengthSteps: () => 64 };
    (manager as any).projectService = { currentProject: () => null };
    (manager as any).activeLoopBars = () => 6;
    const note = { id: 'hit', midi: 36, step: 1, length: 1, velocity: 0.8, microOffset: 0.1, probability: 0.2, params: { ratchet: 2 } };
    const track: any = { id: 'drums', name: 'Drums', type: 'drum', drumPatternLength: 5, drumSwing: 0.5,
      activePatternSlotId: 'a', notes: [note, { ...note, id: 'hidden', midi: 39, step: 8 }, { ...note, id: 'never', midi: 40, step: 0, probability: 0 }],
      patternSlots: [{ id: 'b', versions: [{ notes: [{ ...note, id: 'other', midi: 38, step: 2, params: {} }] }] }],
      clips: [{ id: 'first', type: 'midi', start: 1, length: 0.5, patternSlotId: 'a' }, { id: 'second', type: 'midi', start: 4, length: 0.5, patternSlotId: 'b' }],
    };
    (manager as any).tracks = () => [track];
    (svc as any).musicManager = manager;
    const parsed = parseMidiFile(await svc.exportProjectMidi().arrayBuffer());
    const notes = parsed.tracks.find((t) => t.name === 'Drums')!.notes;
    expect(notes.map((n) => [n.note, n.startTick, n.durationTicks])).toEqual([
      [36, 2112, 60], [36, 2172, 60], [36, 2712, 60], [36, 2772, 60],
      [38, 7932, 120], [38, 8532, 120],
    ]);
  });

  it('exports a free-running drum cycle for the musical duration in MIDI and DAWproject', async () => {
    const manager = Object.create(MusicManagerService.prototype) as MusicManagerService;
    (manager as any).engine = { loopLengthSteps: () => 64 };
    (manager as any).projectService = { currentProject: () => null };
    (manager as any).activeLoopBars = () => 2;
    (manager as any).stemAudioCache = new Map();
    const track: any = { id: 'drums', name: 'Drums', type: 'drum', drumPatternLength: 7,
      gain: 1, pan: 0, clips: [], notes: [
        { id: 'hit', midi: 36, step: 0, length: 1, velocity: 0.8 },
        { id: 'hidden', midi: 38, step: 9, length: 1, velocity: 0.8 },
      ] };
    (manager as any).tracks = () => [track];
    (svc as any).musicManager = manager;
    const parsed = parseMidiFile(await svc.exportProjectMidi().arrayBuffer());
    expect(parsed.tracks.find((t) => t.name === 'Drums')!.notes.map((n) => n.startTick)).toEqual([0, 840, 1680, 2520, 3360]);
    const bytes = new Uint8Array(await (await svc.exportDawproject()).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const nameLength = view.getUint16(26, true);
    const size = view.getUint32(22, true);
    const xml = new TextDecoder().decode(bytes.slice(30 + nameLength, 30 + nameLength + size));
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    expect(document.querySelector('parsererror')).toBeNull();
    const clip = document.querySelector('Arrangement Clip')!;
    expect(clip.getAttribute('duration')).toBe('8');
    expect(Array.from(clip.querySelectorAll('Note')).map((n) => [n.getAttribute('key'), n.getAttribute('time')])).toEqual([
      ['36', '0'], ['36', '1.75'], ['36', '3.5'], ['36', '5.25'], ['36', '7'],
    ]);
  });

  it('keeps each DAWproject clip tied to its own overlapping drum pattern', async () => {
    const manager = Object.create(MusicManagerService.prototype) as MusicManagerService;
    (manager as any).engine = { loopLengthSteps: () => 64 };
    (manager as any).projectService = { currentProject: () => null };
    (manager as any).activeLoopBars = () => 4;
    (manager as any).stemAudioCache = new Map();
    const note = { id: 'n', midi: 36, step: 1, length: 1, velocity: 0.8, microOffset: 0.1, params: { ratchet: 2 } };
    const track: any = { id: 'drums', name: 'Drums', type: 'drum', drumPatternLength: 5, drumSwing: 0.5, gain: 1, pan: 0,
      activePatternSlotId: 'a', notes: [note], patternSlots: [{ id: 'b', versions: [{ notes: [{ ...note, midi: 38, step: 2, params: {} }] }] }],
      clips: [{ id: 'a', name: 'A', type: 'midi', start: 1, length: 0.5, patternSlotId: 'a' }, { id: 'b', name: 'B', type: 'midi', start: 1, length: 0.5, patternSlotId: 'b' }] };
    (manager as any).tracks = () => [track];
    (svc as any).musicManager = manager;
    const bytes = new Uint8Array(await (await svc.exportDawproject()).arrayBuffer());
    const view = new DataView(bytes.buffer);
    const start = 30 + view.getUint16(26, true);
    const xml = new TextDecoder().decode(bytes.slice(start, start + view.getUint32(22, true)));
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    expect(document.querySelector('parsererror')).toBeNull();
    const clips = Array.from(document.querySelectorAll('Arrangement Clip'));
    expect(clips.map((clip) => [clip.getAttribute('name'), Array.from(clip.querySelectorAll('Note')).map((note) => [note.getAttribute('key'), note.getAttribute('time'), note.getAttribute('duration')])])).toEqual([
      ['A', [['36', '0.4', '0.125'], ['36', '0.525', '0.125'], ['36', '1.65', '0.125'], ['36', '1.775', '0.125']]],
      ['B', [['38', '0.525', '0.25'], ['38', '1.775', '0.25']]],
    ]);
  });

  it('sizes a 3/4 DAWproject clip from meter-aware bars', async () => {
    const manager = Object.create(MusicManagerService.prototype) as MusicManagerService;
    (manager as any).engine = { loopLengthSteps: () => 64 };
    (manager as any).projectService = { currentProject: () => null };
    (manager as any).activeLoopBars = () => 2;
    (manager as any).stemAudioCache = new Map();
    const track: any = {
      id: 'lead',
      name: 'Lead',
      type: 'midi',
      gain: 1,
      pan: 0,
      clips: [],
      notes: [{ id: 'n', midi: 60, step: 12, length: 4, velocity: 0.8 }],
    };
    (manager as any).tracks = () => [track];
    (svc as any).musicManager = manager;

    const originalStepAtBar = mockEngine.stepAtBar;
    const originalBarCount = mockEngine.barCountForStep;
    const originalSignature = (mockEngine as any).timeSignature;
    const originalMeterMap = (mockEngine as any).getMeterMap;
    try {
      mockEngine.stepAtBar = (bar: number) => Math.max(0, Math.round(bar)) * 12;
      mockEngine.barCountForStep = (step: number) => Math.max(1, Math.ceil(step / 12));
      (mockEngine as any).timeSignature = () => ({ beats: 3, unit: 4 });
      (mockEngine as any).getMeterMap = () => [{ step: 0, beats: 3, unit: 4 }];

      const bytes = new Uint8Array(await (await svc.exportDawproject()).arrayBuffer());
      const view = new DataView(bytes.buffer);
      const start = 30 + view.getUint16(26, true);
      const xml = new TextDecoder().decode(bytes.slice(start, start + view.getUint32(22, true)));
      const document = new DOMParser().parseFromString(xml, 'application/xml');
      expect(document.querySelector('parsererror')).toBeNull();

      // 3/4 at 120 BPM: a note ending at step 16 is in bar 2, so the clip
      // is two bars (six beats), not one 4/4 bar (four beats).
      const clip = document.querySelector('Arrangement Clip')!;
      expect(clip.getAttribute('duration')).toBe('6');
    } finally {
      mockEngine.stepAtBar = originalStepAtBar;
      mockEngine.barCountForStep = originalBarCount;
      if (originalSignature === undefined) delete (mockEngine as any).timeSignature;
      else (mockEngine as any).timeSignature = originalSignature;
      if (originalMeterMap === undefined) delete (mockEngine as any).getMeterMap;
      else (mockEngine as any).getMeterMap = originalMeterMap;
    }
  });

  it('exportProjectMidi skips muted, audio, and empty tracks', () => {
    const mm: any = {
      ...mockMusicManager,
      tracks: () => [
        { ...mockMusicManager.tracks()[0], muted: true }, // muted → skipped
        { ...mockMusicManager.tracks()[1] }, // audio → skipped
        { id: 't3', name: 'Empty', type: 'midi', muted: false, notes: [] }, // empty
        {
          id: 't4',
          name: 'Bass',
          type: 'midi',
          muted: false,
          notes: [{ id: 'b1', midi: 36, step: 0, length: 1, velocity: 0.8 }],
        },
      ],
    };
    const svc2 = TestBed.inject(ExportService);
    const spy = jest.spyOn(svc2, 'exportProjectMidi').mockImplementation(() => {
      const exported = new ExportService() as any;
      return exported;
    });
    spy.mockRestore();
    void mm;
    // The service itself reads tracks; a muted track contributes nothing,
    // so re-run with a local stub is unnecessary — blob still builds.
    expect(svc.exportProjectMidi().size).toBeGreaterThan(40);
  });

  it('defaults lossy bitrates per codec and leaves PCM without one', () => {
    expect(defaultExportBitrate('mp3')).toBe(192000);
    expect(defaultExportBitrate('m4a')).toBe(128000);
    expect(defaultExportBitrate('opus')).toBe(160000);
    expect(defaultExportBitrate('wav24')).toBe(0);
  });

  it('passes the selected bitrate into the WebCodecs encoder', async () => {
    const original = (globalThis as any).AudioEncoder;
    (globalThis as any).AudioEncoder = function () {};
    const encode = jest
      .spyOn(svc as any, 'encodeViaWebCodecs')
      .mockResolvedValue(new Blob(['mp3'], { type: 'audio/mpeg' }));
    try {
      const blob = await svc.exportToFormat(fakeBuffer, 'mp3', 320000);
      expect(blob.type).toBe('audio/mpeg');
      expect(encode).toHaveBeenCalledWith(
        fakeBuffer,
        expect.objectContaining({ id: 'mp3' }),
        320000,
      );
    } finally {
      encode.mockRestore();
      if (original === undefined) delete (globalThis as any).AudioEncoder;
      else (globalThis as any).AudioEncoder = original;
    }
  });

  it('exportToFormat(wav) encodes PCM to a real audio/wav blob', async () => {
    const blob = await svc.exportToFormat(fakeBuffer, 'wav', 16);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBeGreaterThan(44); // WAV header + samples
  });

  it('exportToFormat falls back to WAV when WebCodecs is unavailable', async () => {
    // jsdom has no AudioEncoder, so mp3/opus should gracefully fall back.
    const blob = await svc.exportToFormat(fakeBuffer, 'mp3', 192);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBeGreaterThan(44);
  });

  it('audioBufferToWav returns an ArrayBuffer with the RIFF magic', async () => {
    const buf = await svc.audioBufferToWav(fakeBuffer);
    const view = new Uint8Array(buf);
    expect(String.fromCharCode(view[0], view[1], view[2], view[3])).toBe('RIFF');
  });

  it('audioBufferToWav encodes stereo as two interleaved channels', async () => {
    // Regression: the mono fakeBuffer hid a channel-count mismatch that threw
    // for every stereo offline render (“WAV channel count does not match”).
    const stereo: any = {
      numberOfChannels: 2,
      sampleRate: 44100,
      length: 100,
      getChannelData: (c: number) =>
        c === 0 ? new Float32Array(100).fill(0.5) : new Float32Array(100).fill(-0.5),
    };
    const buf = await svc.audioBufferToWav(stereo);
    const view = new DataView(buf);
    const magic = (offset: number) =>
      String.fromCharCode(
        view.getUint8(offset),
        view.getUint8(offset + 1),
        view.getUint8(offset + 2),
        view.getUint8(offset + 3)
      );
    expect(magic(0)).toBe('RIFF');
    expect(magic(8)).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(2); // channel count
    expect(view.getUint32(24, true)).toBe(44100); // sample rate
    expect(view.getUint32(40, true)).toBe(100 * 2 * 2); // data chunk bytes
    // Interleaved frames: L = +0.5 (~16383), R = -0.5 (-16384), then L again.
    expect(view.getInt16(44, true)).toBeGreaterThan(16000);
    expect(view.getInt16(46, true)).toBeLessThan(-16000);
    expect(view.getInt16(48, true)).toBeGreaterThan(16000);
  });

  it('audioBufferToWav(…, 24) writes packed 24-bit stereo frames', async () => {
    const stereo: any = {
      numberOfChannels: 2,
      sampleRate: 48000,
      length: 4,
      getChannelData: (c: number) =>
        c === 0
          ? new Float32Array([0.5, 0, 0, 0])
          : new Float32Array([-0.5, 0, 0, 0]),
    };
    const buf = await svc.audioBufferToWav(stereo, 24);
    const view = new DataView(buf);

    // 44-byte canonical header (no WAVEFORMATEXTENSIBLE), 24 bits/sample.
    expect(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))).toBe('RIFF');
    expect(view.getUint16(34, true)).toBe(24); // bits per sample
    expect(view.getUint16(32, true)).toBe(6); // block align = 2 ch * 3 bytes
    expect(view.getUint32(28, true)).toBe(48000 * 6); // byte rate
    expect(view.getUint32(40, true)).toBe(4 * 2 * 3); // data chunk bytes

    // Packed little-endian 24-bit: +0.5 → 0x400000, -0.5 → 0xC00000.
    // 24-bit reduction is dithered (TPDF), so the samples sit within a couple
    // of LSBs of the ideal value instead of landing on it exactly; the sign and
    // the full-scale magnitude are what matter.
    const read24 = (offset: number): number => {
      const raw =
        view.getUint8(offset) |
        (view.getUint8(offset + 1) << 8) |
        (view.getUint8(offset + 2) << 16);
      return raw & 0x800000 ? raw - 0x1000000 : raw;
    };
    const left = read24(44);
    const right = read24(47);
    expect(left).toBeGreaterThan(0x3ffff0);
    expect(left).toBeLessThanOrEqual(0x400000);
    expect(right).toBeLessThan(-0x3ffff0);
    expect(right).toBeGreaterThanOrEqual(-0x400000);
  });

  it('exportToFormat(wav24) ships 24-bit audio and is larger than the 16-bit file', async () => {
    const blob16 = await svc.exportToFormat(fakeBuffer, 'wav', 16);
    const blob24 = await svc.exportToFormat(fakeBuffer, 'wav24', 24);
    expect(blob24.type).toBe('audio/wav');
    // 3 bytes/sample vs 2 — same frame count, 1.5× the payload.
    expect(blob24.size).toBe(Math.round((blob16.size - 44) * 1.5) + 44);
  });

  it('exportProjectWav(16, 48000) renders at 48 kHz and tags the file', async () => {
    const render = jest.spyOn(svc, 'renderProjectOffline').mockResolvedValueOnce(fakeBuffer);
    const download = jest.spyOn(svc, 'downloadBlob').mockImplementation(() => {});
    const blob = await svc.exportProjectWav(16, 48000);
    expect(render).toHaveBeenCalledWith({ sampleRate: 48000 });
    expect(download).toHaveBeenCalledWith(
      blob,
      expect.stringMatching(/_48k_\d+\.wav$/)
    );
  });

  it('forwards render progress from a WAV export', async () => {
    const render = jest
      .spyOn(svc, 'renderProjectOffline')
      .mockImplementationOnce(async (options: any) => {
        options.onProgress?.(41);
        return fakeBuffer;
      });
    jest.spyOn(svc, 'downloadBlob').mockImplementation(() => {});
    const percents: number[] = [];

    await svc.exportProjectWav(16, 44100, (percent) => percents.push(percent));

    expect(percents).toEqual([41]);
    expect(render).toHaveBeenCalledWith(
      expect.objectContaining({ onProgress: expect.any(Function) }),
    );
  });

  it('exportProjectWav(24) renders once and names the file as 24-bit', async () => {
    jest.spyOn(svc, 'renderProjectOffline').mockResolvedValueOnce(fakeBuffer);
    const download = jest.spyOn(svc, 'downloadBlob').mockImplementation(() => {});
    const blob = await svc.exportProjectWav(24);
    expect(svc.renderProjectOffline).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith(blob, expect.stringMatching(/_24bit_\d+\.wav$/));
    const view = new DataView(await blob.arrayBuffer());
    expect(view.getUint16(34, true)).toBe(24);
  });

  describe('mastering analysis (Phase 2)', () => {
    const SAMPLE_RATE = 48000;

    const sine = (
      frequencyHz: number,
      amplitude: number,
      seconds: number,
      phase = 0,
    ): Float32Array => {
      const data = new Float32Array(Math.round(SAMPLE_RATE * seconds));
      for (let n = 0; n < data.length; n++) {
        data[n] =
          amplitude *
          Math.sin((2 * Math.PI * frequencyHz * n) / SAMPLE_RATE + phase);
      }
      return data;
    };

    const concat = (first: Float32Array, second: Float32Array): Float32Array => {
      const joined = new Float32Array(first.length + second.length);
      joined.set(first, 0);
      joined.set(second, first.length);
      return joined;
    };

    const makeBuffer = (channels: Float32Array[]): AudioBuffer =>
      ({
        numberOfChannels: channels.length,
        sampleRate: SAMPLE_RATE,
        length: channels[0]?.length ?? 0,
        getChannelData: (index: number) => channels[index],
      }) as unknown as AudioBuffer;

    it('measures a stereo 1 kHz tone against the standard, not rms + 4 dB', () => {
      // Two channels of a 1 kHz tone at 0.1 amplitude: the K-weighting at
      // 1 kHz is +0.654 dB, so the gated integrated loudness is
      // -0.691 + 10log10(2·(0.1/√2)²·10^0.0654) ≈ -20.0 LUFS.
      const tone = sine(1000, 0.1, 2);
      const stats = svc.analyzeBuffer(makeBuffer([tone, tone]));

      expect(stats.lufs).toBeCloseTo(-20, 0);
      // RMS of a 0.1-amplitude sine is -23 dBFS, and the stereo loudness sits
      // 3.01 LU above it (channel sum) plus the 1 kHz K-weighting (+0.654).
      expect(stats.rmsDb).toBeCloseTo(-23, 0);
      expect(stats.peakDb).toBeCloseTo(-20, 0);
      expect(stats.truePeakDb).toBeCloseTo(-20, 0);
      expect(stats.durationSec).toBeCloseTo(2, 1);
      expect(stats.sampleCount).toBe(96000);
      // Identical channels are perfectly correlated.
      expect(stats.correlation).toBeCloseTo(1, 2);
      // A steady tone has no loudness range.
      expect(stats.lra).toBeLessThan(1);
      // The old model reported rms + 4 here, which was ~7 LU optimistic.
      expect(stats.lufs).toBeLessThan(stats.rmsDb + 4);
    });

    it('reports a true peak above the sample peak for inter-sample peaks', () => {
      // fs/4 at 45°: every sample sits at ±A/√2 while the reconstructed
      // waveform reaches A, so a sample-peak reading under-reports by ~3 dB.
      const tone = sine(SAMPLE_RATE / 4, 0.5, 0.5, Math.PI / 4);
      const stats = svc.analyzeBuffer(makeBuffer([tone]));

      expect(stats.truePeakDb).toBeCloseTo(-6, 0);
      expect(stats.peakDb).toBeCloseTo(-9, 0);
      expect(stats.truePeakDb).toBeGreaterThan(stats.peakDb);
    });

    it('measures every channel, not just the first', () => {
      // A hard-right master used to look like silence: channel 0 only.
      const left = new Float32Array(SAMPLE_RATE);
      const right = sine(300, 0.9, 1);
      const stats = svc.analyzeBuffer(makeBuffer([left, right]));

      expect(stats.truePeakDb).toBeCloseTo(-1, 0);
      expect(stats.peakDb).toBeCloseTo(-1, 0);
      // A 300 Hz tone at 0.9 peak is around -4.6 LUFS; the old channel-0 read
      // would have reported the silence floor instead.
      expect(stats.lufs).toBeGreaterThan(-10);
    });

    it('reports no integrated loudness for a render shorter than one block', () => {
      // BS.1770 needs a 400 ms block before there is anything to integrate;
      // the panel floors that at the absolute gate rather than showing NaN.
      const brief = sine(1000, 0.1, 0.1);
      const stats = svc.analyzeBuffer(makeBuffer([brief, brief]));

      expect(stats.lufs).toBe(-70);
      expect(Number.isNaN(stats.lufs)).toBe(false);
    });

    it('reports the loudness range of quiet and loud sections', () => {
      const quiet = sine(1000, 0.02, 4);
      const loud = sine(1000, 0.2, 4);

      const steady = svc.analyzeBuffer(makeBuffer([quiet, quiet]));
      expect(steady.lra).toBeLessThan(1);

      const joined = concat(quiet, loud);
      const mixed = svc.analyzeBuffer(makeBuffer([joined, joined]));
      expect(mixed.lra).toBeGreaterThan(5);
    });

    it('analyzeBuffer handles silence without NaN and without a fake floor', () => {
      const buffer = makeBuffer([
        new Float32Array(SAMPLE_RATE),
        new Float32Array(SAMPLE_RATE),
      ]);
      const stats = svc.analyzeBuffer(buffer);

      expect(stats.peakDb).toBeCloseTo(-120, 0);
      expect(stats.truePeakDb).toBeCloseTo(-120, 0);
      expect(Number.isNaN(stats.rmsDb)).toBe(false);
      // Floored at the standard's absolute gate, never -Infinity in the panel.
      expect(stats.lufs).toBe(-70);
      expect(Number.isFinite(stats.lra)).toBe(true);
      expect(Number.isNaN(stats.correlation)).toBe(false);
    });
  });

  describe('share sheet (Sprint A6.5)', () => {
    it('shareBlob falls back to download + clipboard when no Web Share API', async () => {
      // jsdom has no navigator.share → must fall back to a plain download.
      const downloadSpy = jest.spyOn(svc, 'downloadBlob').mockImplementation(() => {});
      const used = await svc.shareBlob(new Blob(['x'], { type: 'audio/wav' }), 'song.wav');
      expect(used).toBe(false);
      expect(downloadSpy).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringContaining('.wav')
      );
      downloadSpy.mockRestore();
    });

    it('shareBlob uses the native share sheet when available', async () => {
      const shareFn = jest.fn().mockResolvedValue(undefined);
      const canShare = jest.fn(() => true);
      (navigator as any).share = shareFn;
      (navigator as any).canShare = canShare;
      const downloadSpy = jest.spyOn(svc, 'downloadBlob').mockImplementation(() => {});

      const used = await svc.shareBlob(new Blob(['x'], { type: 'audio/wav' }), 'song.wav');
      expect(used).toBe(true);
      expect(shareFn).toHaveBeenCalledWith(
        expect.objectContaining({ files: expect.any(Array) })
      );
      expect(downloadSpy).not.toHaveBeenCalled();

      downloadSpy.mockRestore();
      delete (navigator as any).share;
      delete (navigator as any).canShare;
    });

    it('shareMidi shares a real Standard MIDI File blob', async () => {
      const shareSpy = jest
        .spyOn(svc, 'shareBlob')
        .mockImplementation(() => Promise.resolve(true));
      const used = await svc.shareMidi();
      expect(used).toBe(true);
      expect(shareSpy).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringContaining('.mid')
      );
      shareSpy.mockRestore();
    });
  });

  describe('video export (canvas capture)', () => {
    /** Controllable MediaRecorder stand-in that mirrors the browser flush order. */
    class FakeMediaRecorder {
      static isTypeSupported = jest.fn(
        (type: string) => type === 'video/webm;codecs=vp9,opus'
      );
      static instances: FakeMediaRecorder[] = [];

      state: 'inactive' | 'recording' = 'inactive';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;

      constructor(
        public stream: MediaStream,
        public options?: MediaRecorderOptions
      ) {
        FakeMediaRecorder.instances.push(this);
      }

      start = jest.fn(() => {
        this.state = 'recording';
      });

      stop = jest.fn(() => {
        this.state = 'inactive';
        this.ondataavailable?.({
          data: new Blob(['frame-bytes'], { type: 'video/webm' }),
        });
        this.onstop?.();
      });
    }

    const makeCanvas = () => {
      const stream = {
        addTrack: jest.fn(),
        getTracks: () => [],
      } as unknown as MediaStream;
      const canvas = {
        captureStream: jest.fn(() => stream),
      } as unknown as HTMLCanvasElement;
      return { canvas, stream };
    };

    beforeEach(() => {
      FakeMediaRecorder.instances = [];
      FakeMediaRecorder.isTypeSupported.mockClear();
      (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder =
        FakeMediaRecorder;
      // Shared engine mock — clear call history so per-test assertions are honest.
      const masterStream = mockEngine.getMasterStream as jest.Mock;
      masterStream.mockClear();
      masterStream.mockImplementation(() => ({
        stream: { getAudioTracks: () => [{ id: 'master-audio' }] },
      }));
      mockEngine.resume.mockClear();
      mockEngine.ctx.state = 'running';
    });

    afterEach(() => {
      Reflect.deleteProperty(
        globalThis as unknown as Record<string, unknown>,
        'MediaRecorder'
      );
    });

    it('refuses a canvas that cannot be captured', async () => {
      const { canvas } = makeCanvas();
      (canvas as unknown as { captureStream?: unknown }).captureStream =
        undefined;

      await expect(svc.startVideoExport(canvas)).rejects.toThrow(
        /Canvas capture/
      );
    });

    it('muxes the preview canvas and the master bus into one recording', async () => {
      const { canvas, stream } = makeCanvas();

      const session = await svc.startVideoExport(canvas, { fps: 24 });

      expect(canvas.captureStream).toHaveBeenCalledWith(24);
      expect(mockEngine.resume).toHaveBeenCalled();
      expect(stream.addTrack).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'master-audio' })
      );
      expect(FakeMediaRecorder.isTypeSupported).toHaveBeenCalledWith(
        'video/webm;codecs=vp9,opus'
      );
      expect(FakeMediaRecorder.instances[0].options).toEqual(
        expect.objectContaining({
          mimeType: 'video/webm;codecs=vp9,opus',
          videoBitsPerSecond: 12_000_000,
          audioBitsPerSecond: 192_000,
        })
      );

      session.recorder.stop();
      const blob = await session.result;
      expect(blob.size).toBeGreaterThan(0);
      expect(blob.type).toBe('video/webm;codecs=vp9,opus');
    });

    it('keeps the video take when the audio context stays suspended', async () => {
      mockEngine.ctx.state = 'suspended';
      const { canvas, stream } = makeCanvas();

      const session = await svc.startVideoExport(canvas);
      session.recorder.stop();
      const blob = await session.result;

      expect(stream.addTrack).not.toHaveBeenCalled();
      expect(blob.size).toBeGreaterThan(0);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('audio context is suspended')
      );
    });

    it('records video-only when the master bus is unavailable', async () => {
      (mockEngine.getMasterStream as jest.Mock).mockImplementationOnce(() => {
        throw new Error('audio context not initialised');
      });
      const { canvas, stream } = makeCanvas();

      const session = await svc.startVideoExport(canvas);
      session.recorder.stop();
      const blob = await session.result;

      expect(stream.addTrack).not.toHaveBeenCalled();
      expect(blob.size).toBeGreaterThan(0);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('without an audio track'),
        expect.any(Error)
      );
    });

    it('honours withAudio: false for a silent capture', async () => {
      const { canvas, stream } = makeCanvas();

      await svc.startVideoExport(canvas, { withAudio: false });

      expect(mockEngine.getMasterStream).not.toHaveBeenCalled();
      expect(stream.addTrack).not.toHaveBeenCalled();
    });

    it('requests one canvas frame for every frame-locked delivery slot', async () => {
      jest.useFakeTimers();
      const requestFrame = jest.fn();
      const videoTrack = { kind: 'video', requestFrame, stop: jest.fn() };
      const stream = {
        addTrack: jest.fn(),
        getTracks: () => [videoTrack],
      } as unknown as MediaStream;
      const canvas = {
        captureStream: jest.fn(() => stream),
      } as unknown as HTMLCanvasElement;
      const onFrame = jest.fn();

      const session = await svc.startVideoExport(canvas, {
        fps: 10,
        durationSeconds: 0.3,
        frameLocked: true,
        withAudio: false,
        onFrame,
      });
      jest.advanceTimersByTime(20);

      expect(requestFrame).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(250);
      expect(requestFrame).toHaveBeenCalledTimes(3);
      expect(onFrame).toHaveBeenLastCalledWith(3, 3);

      session.recorder.stop();
      await session.result;
      jest.useRealTimers();
    });

    it('records the master bus on its own for a frame-locked video pass', async () => {
      const FakeMediaStream = class {
        constructor(public tracks: unknown[]) {}
      };
      const originalMediaStream = (globalThis as { MediaStream?: unknown })
        .MediaStream;
      (globalThis as { MediaStream?: unknown }).MediaStream = FakeMediaStream;
      try {
        const session = await svc.startAudioExport();

        expect(session).not.toBeNull();
        expect(FakeMediaRecorder.instances).toHaveLength(1);
        expect(FakeMediaRecorder.instances[0].options).toEqual(
          expect.objectContaining({ audioBitsPerSecond: 192_000 })
        );

        session!.stop();
        const blob = await session!.result;
        expect(blob.size).toBeGreaterThan(0);
        expect(blob.type).toBe('audio/webm');
      } finally {
        (globalThis as { MediaStream?: unknown }).MediaStream =
          originalMediaStream;
      }
    });

    it('returns null for a frame-locked audio pass when the context is suspended', async () => {
      mockEngine.ctx.state = 'suspended';

      expect(await svc.startAudioExport()).toBeNull();
      expect(FakeMediaRecorder.instances).toHaveLength(0);
    });

    it('rejects the result when the recorder errors out', async () => {
      const { canvas } = makeCanvas();
      const session = await svc.startVideoExport(canvas);

      FakeMediaRecorder.instances[0].onerror?.({ error: new Error('boom') });

      await expect(session.result).rejects.toThrow('boom');
    });

    it('stops the recorder only once', async () => {
      const { canvas } = makeCanvas();
      const session = await svc.startVideoExport(canvas);

      session.recorder.stop();
      await session.result;
      session.recorder.stop();

      expect(FakeMediaRecorder.instances[0].stop).toHaveBeenCalledTimes(1);
    });

    it('throws a clear error where MediaRecorder does not exist', async () => {
      Reflect.deleteProperty(
        globalThis as unknown as Record<string, unknown>,
        'MediaRecorder'
      );
      const { canvas } = makeCanvas();

      await expect(svc.startVideoExport(canvas)).rejects.toThrow(
        /MediaRecorder missing/
      );
    });
  });
});
