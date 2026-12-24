import {
  albumPlacements,
  albumTotalDuration,
  buildCueSheet,
  clampAlbumGap,
  decodeAlbumFiles,
  formatAlbumDuration,
  formatCueTime,
  renderAlbumBuffer,
  type AlbumTrack,
} from './album-sequencing.util';

describe('album sequencing utilities', () => {
  const tracks = [
    { id: 'a', title: 'Intro', fileName: '01 Intro.wav', durationSec: 180 },
    { id: 'b', title: 'Single', fileName: '02 Single.wav', durationSec: 240 },
  ];

  it('places tracks in order with the gap and excludes a trailing gap', () => {
    const placements = albumPlacements(tracks, 2);
    expect(placements[0]).toMatchObject({ startSec: 0, endSec: 180 });
    expect(placements[1]).toMatchObject({ startSec: 182, endSec: 422 });
    expect(albumTotalDuration(tracks, 2)).toBe(422);
  });

  it('formats CUE times at 75 frames per second', () => {
    expect(formatCueTime(0)).toBe('00:00:00');
    expect(formatCueTime(182)).toBe('03:02:00');
    expect(formatCueTime(1.5)).toBe('00:01:38');
    expect(formatAlbumDuration(422)).toBe('7:02');
  });

  it('builds a CUE sheet whose index times match the gaps', () => {
    const cue = buildCueSheet('album.wav', tracks, 2.5, 'My Album');
    expect(cue).toContain('TITLE "My Album"');
    expect(cue).toContain('FILE "album.wav" WAVE');
    expect(cue).toContain('  TRACK 01 AUDIO');
    expect(cue).toContain('    TITLE "Intro"');
    expect(cue).toContain('    INDEX 01 00:00:00');
    expect(cue).toContain('  TRACK 02 AUDIO');
    expect(cue).toContain('    INDEX 01 03:02:38');
  });

  it('clamps the gap and falls back for bad values', () => {
    expect(clampAlbumGap(-5)).toBe(0);
    expect(clampAlbumGap(99)).toBe(30);
    expect(clampAlbumGap(Number.NaN)).toBe(2);
  });

  it('decodes picked masters on the caller context and leaves it open', async () => {
    const decodeAudioData = jest.fn().mockResolvedValue({ duration: 3.5 });
    const sharedContext: any = {
      state: 'running',
      decodeAudioData,
      close: jest.fn(),
    };
    const file = {
      name: '01 Intro.mp3',
      arrayBuffer: async () => new ArrayBuffer(8),
    } as unknown as File;

    const decoded = await decodeAlbumFiles([file], sharedContext);

    expect(decodeAudioData).toHaveBeenCalledTimes(1);
    expect(decoded).toHaveLength(1);
    expect(decoded[0].title).toBe('01 Intro');
    expect(sharedContext.close).not.toHaveBeenCalled();
  });

  it('renders the album into one buffer with the chosen gap', async () => {
    const created: Array<{ buffer: any; connect: jest.Mock; start: jest.Mock }> = [];
    const render = jest.fn(async () => ({ duration: 422 }));
    const offlineCtor = jest.fn().mockImplementation(() => ({
      destination: {},
      createBufferSource: jest.fn(() => {
        const source = { buffer: null, connect: jest.fn(), start: jest.fn() };
        created.push(source);
        return source;
      }),
      startRendering: render,
    }));
    const original = (globalThis as any).OfflineAudioContext;
    (globalThis as any).OfflineAudioContext = offlineCtor;
    try {
      const buffers = tracks.map((track, index) => ({
        ...track,
        buffer: { duration: track.durationSec, index } as any,
      })) as AlbumTrack[];
      const result = await renderAlbumBuffer(buffers, 2, 48000);
      expect(offlineCtor).toHaveBeenCalledWith(2, 422 * 48000, 48000);
      expect(created).toHaveLength(2);
      expect(created[0].start).toHaveBeenCalledWith(0);
      expect(created[1].start).toHaveBeenCalledWith(182);
      expect(result).toEqual({ duration: 422 });
    } finally {
      (globalThis as any).OfflineAudioContext = original;
    }
  });
});
