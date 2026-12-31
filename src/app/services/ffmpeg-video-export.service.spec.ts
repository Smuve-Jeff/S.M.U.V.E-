import {
  FfmpegVideoExportService,
  buildConcatArgs,
  buildFrameLockedMp4Args,
  buildFrameLockedWebmArgs,
  buildMp4Args,
  validateMp4Bytes,
  validateMp4Blob,
  type FfmpegLike,
} from './ffmpeg-video-export.service';
import { TestBed } from '@angular/core/testing';
import { toBlobURL } from '@ffmpeg/util';
import { LoggingService } from './logging.service';

jest.mock('@ffmpeg/ffmpeg', () => ({
  FFmpeg: class {
    load = jest.fn(async () => true);
    on = jest.fn();
    terminate = jest.fn();
  },
}));
jest.mock('@ffmpeg/util', () => ({
  fetchFile: jest.fn(),
  toBlobURL: jest.fn(async () => {
    throw new TypeError('Failed to fetch');
  }),
}));

/** Build a minimal but structurally valid MP4 byte sequence. */
function fakeMp4(brand = 'isom'): Uint8Array {
  const enc = new TextEncoder();
  const box = (type: string, payload = '') => {
    const body = enc.encode(type + payload);
    const size = body.length + 4;
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, size);
    const out = new Uint8Array(size + 4);
    out.set(header);
    out.set(body, 4);
    return out;
  };
  const parts = [
    box('ftyp', brand + '\0\0\0\0isomiso2'),
    box('moov', 'tracks'),
    box('mdat', 'frame-bytes'),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function fakeFfmpeg(output: Uint8Array, exitCode = 0): FfmpegLike & { calls: string[][]; written: Map<string, Uint8Array> } {
  const written = new Map<string, Uint8Array>();
  const calls: string[][] = [];
  return {
    loaded: true,
    calls,
    written,
    load: jest.fn(async () => true),
    writeFile: jest.fn(async (path: string, data: Uint8Array) => { written.set(path, data); }),
    exec: jest.fn(async (args: string[]) => { calls.push(args); return exitCode; }),
    readFile: jest.fn(async () => output),
    deleteFile: jest.fn(async (path: string) => { written.delete(path); }),
    on: jest.fn(),
  } as unknown as FfmpegLike & { calls: string[][]; written: Map<string, Uint8Array> };
}

describe('validateMp4Bytes (export-validity)', () => {
  it('accepts a structurally valid MP4 with ftyp/moov/mdat', () => {
    const result = validateMp4Bytes(fakeMp4());
    expect(result.valid).toBe(true);
    expect(result.brand).toBe('isom');
    expect(result.hasMoov).toBe(true);
    expect(result.hasMdat).toBe(true);
  });

  it('rejects a WebM/EBML capture masquerading as an export', () => {
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, ...new TextEncoder().encode('webm')]);
    const result = validateMp4Bytes(webm);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/WebM/);
  });

  it('rejects truncated output with no moov box', () => {
    const bytes = fakeMp4().slice(0, 24);
    expect(validateMp4Bytes(bytes).valid).toBe(false);
  });

  it('rejects empty and tiny output', () => {
    expect(validateMp4Bytes(new Uint8Array(0)).valid).toBe(false);
    expect(validateMp4Bytes(new Uint8Array([1, 2, 3])).valid).toBe(false);
  });

  it('validateMp4Blob round-trips a Blob', async () => {
    const blob = new Blob([fakeMp4() as BlobPart], { type: 'video/mp4' });
    await expect(validateMp4Blob(blob)).resolves.toMatchObject({ valid: true, brand: 'isom' });
  });
});

describe('buildMp4Args', () => {
  it('encodes libx264 + AAC with faststart', () => {
    const args = buildMp4Args();
    expect(args).toContain('libx264');
    expect(args).toContain('yuv420p');
    expect(args).toContain('aac');
    expect(args).toContain('+faststart');
    expect(args[args.length - 1]).toBe('output.mp4');
  });
});

describe('buildMp4Args trim', () => {
  it('trims the recorder tail guard to the requested section length', () => {
    const args = buildMp4Args('in.webm', 'out.mp4', { trimSeconds: 120 });
    expect(args.slice(args.indexOf('-t'), args.indexOf('-t') + 2)).toEqual([
      '-t',
      '120.000',
    ]);
  });

  it('does not add a trim when no duration is requested', () => {
    expect(buildMp4Args('in.webm', 'out.mp4')).not.toContain('-t');
  });

  it('puts a slow capture back on the requested delivery grid', () => {
    const args = buildMp4Args('in.webm', 'out.mp4', {
      frameRate: 30,
      trimSeconds: 5,
    });
    const filter = args[args.indexOf('-vf') + 1];

    expect(filter).toContain('fps=30');
    expect(filter).toContain('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  });
});

describe('buildConcatArgs', () => {
  it('stream-copies matching MP4 sections', () => {
    const args = buildConcatArgs('list.txt', 'film.mp4', { copy: true });
    expect(args).toEqual([
      '-y', '-f', 'concat', '-safe', '0', '-i', 'list.txt',
      '-c', 'copy', '-movflags', '+faststart', 'film.mp4',
    ]);
  });

  it('re-encodes mismatched sections into one H.264/AAC master', () => {
    const args = buildConcatArgs('list.txt', 'film.mp4');
    expect(args).toContain('libx264');
    expect(args).toContain('aac');
    expect(args).toContain('+faststart');
    expect(args[args.length - 1]).toBe('film.mp4');
  });
});

describe('frame-locked mux arguments', () => {
  it('maps the frame-locked video and separate audio without retiming', () => {
    const args = buildFrameLockedMp4Args('video.webm', 'audio.webm', 'master.mp4', {
      frameRate: 60,
      trimSeconds: 8,
    });

    expect(args).toEqual(
      expect.arrayContaining([
        '-i',
        'video.webm',
        '-i',
        'audio.webm',
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        'libx264',
        '-c:a',
        'aac',
        '-r',
        '60',
      ]),
    );
    expect(args).not.toContain('-vf');
    expect(args[args.indexOf('-t') + 1]).toBe('8.000');
  });

  it('maps the audio already inside the frame-locked video for MP4', () => {
    const args = buildFrameLockedMp4Args('video.webm', null, 'master.mp4', {
      audioFromVideo: true,
    });

    expect(args).toEqual(
      expect.arrayContaining(['-map', '0:v:0', '-map', '0:a:0?', '-c:a', 'aac']),
    );
    expect(args).not.toContain('-an');
  });

  it('drops audio cleanly when the host had no audio track', () => {
    const args = buildFrameLockedMp4Args('video.webm', null, 'master.mp4');

    expect(args).toContain('-an');
    expect(args).not.toContain('audio.webm');
  });

  it('stream-copies both tracks for a WebM delivery', () => {
    const args = buildFrameLockedWebmArgs('video.webm', 'audio.webm', 'master.webm', {
      trimSeconds: 5,
    });

    expect(args).toEqual(
      expect.arrayContaining(['-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-t', '5.000']),
    );
  });
});

describe('FfmpegVideoExportService', () => {
  let svc: FfmpegVideoExportService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        FfmpegVideoExportService,
        { provide: LoggingService, useValue: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } },
      ],
    });
    svc = TestBed.inject(FfmpegVideoExportService);
  });

  it('reports a clear message when the FFmpeg core download fails', async () => {
    (toBlobURL as jest.Mock).mockClear();
    await expect(svc.loadFfmpeg()).rejects.toThrow(
      'The FFmpeg core could not load. Check the connection and retry.'
    );
    // A failed download is not cached; the next call retries the download.
    await expect(svc.loadFfmpeg()).rejects.toThrow(
      'The FFmpeg core could not load. Check the connection and retry.'
    );
    expect(toBlobURL).toHaveBeenCalledTimes(2);
  });

  it('transcodes a capture to a validated MP4 blob via a fake FFmpeg', async () => {
    const mp4 = fakeMp4();
    const ffmpeg = fakeFfmpeg(mp4);
    svc.ffmpegLoader = async () => ({
      ffmpeg,
      fetchFile: async (input: Blob) => new Uint8Array(await input.arrayBuffer()),
    });

    const webm = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3])], { type: 'video/webm' });
    const out = await svc.transcodeToMp4(webm);

    expect(out.type).toBe('video/mp4');
    expect(out.size).toBe(mp4.length);
    expect(ffmpeg.exec).toHaveBeenCalledWith(expect.arrayContaining(['libx264', 'aac']));
    // In-memory FS is cleaned up after the encode.
    expect(ffmpeg.written.size).toBe(0);
    await expect(validateMp4Blob(out)).resolves.toMatchObject({ valid: true });
  });

  it('muxes frame-locked video and audio into a validated MP4', async () => {
    const mp4 = fakeMp4();
    const ffmpeg = fakeFfmpeg(mp4);
    svc.ffmpegLoader = async () => ({
      ffmpeg,
      fetchFile: async (input: Blob) => new Uint8Array(await input.arrayBuffer()),
    });

    const out = await svc.muxFrameLocked(
      new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3])], {
        type: 'video/webm',
      }),
      new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 4, 5, 6])], {
        type: 'audio/webm',
      }),
      { container: 'mp4', frameRate: 30, trimSeconds: 5 },
    );

    expect(out.type).toBe('video/mp4');
    expect(ffmpeg.calls[0]).toEqual(
      expect.arrayContaining(['-i', 'frame-locked-video.webm', '-i', 'frame-locked-audio.webm', 'libx264']),
    );
    expect(ffmpeg.written.size).toBe(0);
  });

  it('remuxes a frame-locked WebM without transcoding', async () => {
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
    const ffmpeg = fakeFfmpeg(webm);
    svc.ffmpegLoader = async () => ({
      ffmpeg,
      fetchFile: async () => new Uint8Array([1, 2, 3]),
    });

    const out = await svc.muxFrameLocked(new Blob(['v']), null, {
      container: 'webm',
    });

    expect(out.type).toBe('video/webm');
    expect(ffmpeg.calls[0]).toEqual(
      expect.arrayContaining(['-c', 'copy', 'output.webm']),
    );
  });

  it('throws when FFmpeg output fails MP4 validation', async () => {
    const ffmpeg = fakeFfmpeg(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 9, 9, 9]));
    svc.ffmpegLoader = async () => ({
      ffmpeg,
      fetchFile: async () => new Uint8Array([1, 2, 3]),
    });
    await expect(svc.transcodeToMp4(new Blob(['x']))).rejects.toThrow(/invalid MP4/);
  });

  it('throws on a non-zero FFmpeg exit code', async () => {
    const ffmpeg = fakeFfmpeg(fakeMp4(), 1);
    svc.ffmpegLoader = async () => ({ ffmpeg, fetchFile: async () => new Uint8Array([1]) });
    await expect(svc.transcodeToMp4(new Blob(['x']))).rejects.toThrow(/exited with code 1/);
  });

  it('stitches MP4 sections with stream copy and cleans the in-memory files', async () => {
    const mp4 = fakeMp4();
    const ffmpeg = fakeFfmpeg(mp4);
    svc.ffmpegLoader = async () => ({
      ffmpeg,
      fetchFile: async (input: Blob) => new Uint8Array(await input.arrayBuffer()),
    });

    const out = await svc.stitchToMp4([
      new Blob([mp4 as BlobPart], { type: 'video/mp4' }),
      new Blob([mp4 as BlobPart], { type: 'video/mp4' }),
    ]);

    expect(ffmpeg.calls[0]).toEqual(
      expect.arrayContaining(['-f', 'concat', '-c', 'copy'])
    );
    expect(ffmpeg.written.size).toBe(0);
    await expect(validateMp4Blob(out)).resolves.toMatchObject({ valid: true });
  });

  it('falls back to re-encoding when a stream copy yields invalid bytes', async () => {
    const mp4 = fakeMp4();
    const ffmpeg = fakeFfmpeg(mp4);
    (ffmpeg.exec as jest.Mock).mockImplementation(async (args: string[]) => {
      ffmpeg.calls.push(args);
      if (args.includes('copy')) {
        (ffmpeg.readFile as jest.Mock).mockResolvedValueOnce(
          new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3])
        );
      }
      return 0;
    });
    svc.ffmpegLoader = async () => ({
      ffmpeg,
      fetchFile: async (input: Blob) => new Uint8Array(await input.arrayBuffer()),
    });

    const out = await svc.stitchToMp4([
      new Blob([mp4 as BlobPart], { type: 'video/mp4' }),
      new Blob([mp4 as BlobPart], { type: 'video/mp4' }),
    ]);

    expect(ffmpeg.calls).toHaveLength(2);
    expect(ffmpeg.calls[1]).toContain('libx264');
    await expect(validateMp4Blob(out)).resolves.toMatchObject({ valid: true });
  });

  it('re-encodes WebM sections into an MP4 master', async () => {
    const mp4 = fakeMp4();
    const ffmpeg = fakeFfmpeg(mp4);
    svc.ffmpegLoader = async () => ({
      ffmpeg,
      fetchFile: async (input: Blob) => new Uint8Array(await input.arrayBuffer()),
    });

    const out = await svc.stitchToMp4([
      new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: 'video/webm' }),
      new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: 'video/webm' }),
    ]);

    expect(ffmpeg.calls[0]).toContain('libx264');
    await expect(validateMp4Blob(out)).resolves.toMatchObject({ valid: true });
  });

  it('refuses to stitch fewer than two sections', async () => {
    await expect(
      svc.stitchToMp4([new Blob(['one'], { type: 'video/mp4' })])
    ).rejects.toThrow(/at least two/);
  });

  it('refuses an empty capture without loading FFmpeg', async () => {
    const loader = jest.fn();
    svc.ffmpegLoader = loader;
    await expect(svc.transcodeToMp4(new Blob([]))).rejects.toThrow(/no bytes/);
    expect(loader).not.toHaveBeenCalled();
  });
});
