import {
  SampleStreamer,
  createBlobSampleStreamer,
  createWavSampleStreamer,
} from '../sample-streamer.service';
import type {
  CompressedAudioBufferWindow,
  CompressedAudioSource,
} from '../compressed-audio-source';

function fakeBuffer(
  channels: Float32Array[],
  sampleRate: number,
): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  return {
    numberOfChannels: channels.length,
    sampleRate,
    length,
    duration: length / sampleRate,
    getChannelData: (channel: number) =>
      channels[Math.max(0, Math.min(channel, channels.length - 1))],
    copyFromChannel: () => {},
    copyToChannel: () => {},
  } as unknown as AudioBuffer;
}

/** 0.5 s packets whose sample values equal their absolute frame index. */
function fakeCompressedSource(options: {
  duration: number;
  sampleRate?: number;
  channels?: number;
}): {
  source: CompressedAudioSource;
  buffersCalls: Array<[number, number]>;
  isDisposed: () => boolean;
} {
  const sampleRate = options.sampleRate ?? 10;
  const channels = options.channels ?? 2;
  const packetFrames = Math.max(1, Math.round(sampleRate / 2));
  const packetCount = Math.round(options.duration * 2);
  const packets = Array.from({ length: packetCount }, (_, index) => {
    const timestamp = index / 2;
    const startFrame = index * packetFrames;
    const data = Array.from({ length: channels }, (__, channel) =>
      Float32Array.from(
        { length: packetFrames },
        (_, i) => (channel === 0 ? 1 : -1) * (startFrame + i),
      ),
    );
    return {
      timestamp,
      duration: packetFrames / sampleRate,
      buffer: fakeBuffer(data, sampleRate),
    };
  });
  const buffersCalls: Array<[number, number]> = [];
  let disposed = false;
  const source: CompressedAudioSource = {
    duration: options.duration,
    sampleRate,
    channels,
    async *buffers(startSeconds, endSeconds) {
      buffersCalls.push([startSeconds, endSeconds]);
      for (const packet of packets) {
        const packetEnd = packet.timestamp + packet.duration;
        if (packetEnd <= startSeconds || packet.timestamp >= endSeconds) {
          continue;
        }
        yield packet as CompressedAudioBufferWindow;
      }
    },
    dispose() {
      disposed = true;
    },
  };
  return { source, buffersCalls, isDisposed: () => disposed };
}

function extended80(value: number): Uint8Array {
  const out = new Uint8Array(10);
  const exponent = Math.floor(Math.log2(value));
  const exp = exponent + 16383;
  let mantissa = BigInt(value) << BigInt(63 - exponent);
  out[0] = (exp >> 8) & 0x7f;
  out[1] = exp & 0xff;
  for (let i = 9; i >= 2; i--) {
    out[i] = Number(mantissa & 0xffn);
    mantissa >>= 8n;
  }
  return out;
}

interface AiffFixtureOptions {
  sampleRate: number;
  channels: number;
  frames: number;
  bitsPerSample?: number;
  aifcCompression?: string;
  littleEndian?: boolean;
  float?: boolean;
  sampleAt: (channel: number, frame: number) => number;
}

function makeAiffBytes(options: AiffFixtureOptions): ArrayBuffer {
  const { sampleRate, channels, frames, sampleAt } = options;
  const bits = options.bitsPerSample ?? 16;
  const bytesPerSample = bits / 8;
  const blockAlign = channels * bytesPerSample;
  const dataBytes = frames * blockAlign;
  const isAifc = options.aifcCompression !== undefined;
  const commBodySize = isAifc ? 23 : 18;
  const commChunkSize = 8 + commBodySize;
  const ssndAt = 12 + commChunkSize + (commBodySize & 1);
  const dataAt = ssndAt + 16;
  const total = dataAt + dataBytes;
  const bytes = new ArrayBuffer(total);
  const view = new DataView(bytes);
  const tag = (at: number, value: string) =>
    [...value].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  tag(0, 'FORM');
  view.setUint32(4, total - 8, false);
  tag(8, isAifc ? 'AIFC' : 'AIFF');
  tag(12, 'COMM');
  view.setUint32(16, commBodySize, false);
  view.setUint16(20, channels, false);
  view.setUint32(22, frames, false);
  view.setUint16(26, bits, false);
  new Uint8Array(bytes, 28, 10).set(extended80(sampleRate));
  if (isAifc) {
    tag(38, options.aifcCompression!);
    view.setUint8(42, 0);
  }
  tag(ssndAt, 'SSND');
  view.setUint32(ssndAt + 4, 8 + dataBytes, false);
  view.setUint32(ssndAt + 8, 0, false);
  view.setUint32(ssndAt + 12, 0, false);
  const little = options.littleEndian === true;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const value = sampleAt(channel, frame);
      const at = dataAt + frame * blockAlign + channel * bytesPerSample;
      if (options.float) {
        if (bits === 64) view.setFloat64(at, value, little);
        else view.setFloat32(at, value, little);
      } else if (bits === 8) {
        view.setInt8(at, Math.max(-128, Math.min(127, Math.round(value * 128))));
      } else if (bits === 16) {
        view.setInt16(
          at,
          Math.max(-32768, Math.min(32767, Math.round(value * 32768))),
          little,
        );
      } else if (bits === 24) {
        let sample = Math.max(
          -8388608,
          Math.min(8388607, Math.round(value * 8388608)),
        );
        if (sample < 0) sample += 0x1000000;
        const b0 = sample & 0xff;
        const b1 = (sample >> 8) & 0xff;
        const b2 = (sample >> 16) & 0xff;
        view.setUint8(at, little ? b0 : b2);
        view.setUint8(at + 1, b1);
        view.setUint8(at + 2, little ? b2 : b0);
      } else {
        view.setInt32(
          at,
          Math.max(-2147483648, Math.min(2147483647, Math.round(value * 2147483648))),
          little,
        );
      }
    }
  }
  return bytes;
}

describe('SampleStreamer compressed sources', () => {
  it('decodes only the first bounded window and reports the real file length', async () => {
    const fake = fakeCompressedSource({ duration: 8, sampleRate: 10 });
    const streamer = new SampleStreamer({
      maxResidentSeconds: 2,
      compressedSourceLoader: async () => fake.source,
    });

    await expect(
      streamer.attachCompressedSource('blob:long.mp3', new Blob(['x'])),
    ).resolves.toBe(true);

    expect(streamer.isAsyncWindowed()).toBe(true);
    expect(streamer.getDuration()).toBe(8);
    expect(streamer.getSampleRate()).toBe(10);
    expect(streamer.getChannelCount()).toBe(2);
    expect(streamer.getResidentStartSeconds()).toBe(0);
    expect(streamer.getResidentBuffer()?.duration).toBe(2);
    const channelData = streamer.getResidentBuffer()!.getChannelData(0);
    const leftData = streamer.getResidentBuffer()!.getChannelData(1);
    expect(channelData[0]).toBe(0);
    expect(channelData[19]).toBe(19);
    expect(leftData[0]).toBe(-0);
    expect(leftData[19]).toBe(-19);
    expect(fake.buffersCalls).toEqual([[0, 2]]);
  });

  it('decodes a later window for prepareWindowAt and keeps the cache bounded', async () => {
    const fake = fakeCompressedSource({ duration: 8, sampleRate: 10 });
    const streamer = new SampleStreamer({
      maxResidentSeconds: 2,
      compressedSourceLoader: async () => fake.source,
    });
    await streamer.attachCompressedSource('blob:long.mp3', new Blob(['x']));

    // Seeking into an undecoded window does not return the stale window.
    streamer.setPlayhead(2 * 10);
    expect(streamer.getResidentBuffer()).toBeNull();

    const second = await streamer.prepareWindowAt(2 * 10);
    expect(second).toBeTruthy();
    expect(streamer.getResidentStartSeconds()).toBe(2);
    expect(streamer.getResidentBuffer()?.getChannelData(0)[0]).toBe(20);
    expect(streamer.getResidentBuffer()?.getChannelData(0)[19]).toBe(39);
    expect(fake.buffersCalls).toEqual([
      [0, 2],
      [2, 4],
    ]);

    await streamer.prepareWindowAt(4 * 10);
    await streamer.prepareWindowAt(6 * 10);
    const cache = (streamer as any).compressed.cache as Map<number, AudioBuffer>;
    expect(cache.size).toBeLessThanOrEqual(2);
    expect(cache.has(0)).toBe(true);
    expect(cache.has(60)).toBe(true);

    // Window 0 stayed pinned, so a restart at bar 1 is synchronous and clean.
    streamer.setPlayhead(0);
    expect(streamer.getResidentBuffer()?.duration).toBe(2);
    expect(streamer.getResidentBuffer()?.getChannelData(0)[0]).toBe(0);
    expect(streamer.getResidentBuffer()?.getChannelData(0)[19]).toBe(19);
  });

  it('captures the whole compressed source for project saving', async () => {
    const fake = fakeCompressedSource({ duration: 8, sampleRate: 10 });
    const streamer = new SampleStreamer({
      maxResidentSeconds: 2,
      compressedSourceLoader: async () => fake.source,
    });
    await streamer.attachCompressedSource('blob:long.mp3', new Blob(['x']));
    expect(streamer.getResidentBuffer()?.duration).toBe(2);

    const full = await streamer.captureFullBuffer();

    expect(full).toBeTruthy();
    expect(full!.duration).toBe(8);
    const left = full!.getChannelData(0);
    const right = full!.getChannelData(1);
    expect(left).toHaveLength(80);
    expect(left[0]).toBe(0);
    expect(left[79]).toBe(79);
    expect(right[79]).toBe(-79);
    // The live resident window stays at its bounded size after the save read.
    expect(streamer.getDuration()).toBe(8);
  });

  it('reads a bounded PCM block from a compressed source without a full buffer', async () => {
    const fake = fakeCompressedSource({ duration: 8, sampleRate: 10 });
    const streamer = new SampleStreamer({
      maxResidentSeconds: 2,
      compressedSourceLoader: async () => fake.source,
    });
    await streamer.attachCompressedSource('blob:long.mp3', new Blob(['x']));
    expect(streamer.getFrameCount()).toBe(80);

    const block = await streamer.readPcmBlock(20, 30);

    expect(block).not.toBeNull();
    expect(block![0]).toHaveLength(30);
    expect(block![1]).toHaveLength(30);
    expect(block![0][0]).toBe(20);
    expect(block![0][29]).toBe(49);
    expect(block![1][29]).toBe(-49);
    expect(streamer.getResidentBuffer()?.duration).toBe(2);
  });

  it('reuses one bounded decode window across compressed block reads', async () => {
    const fake = fakeCompressedSource({ duration: 8, sampleRate: 10 });
    const streamer = new SampleStreamer({
      maxResidentSeconds: 2,
      compressedSourceLoader: async () => fake.source,
    });
    await streamer.attachCompressedSource('blob:long.mp3', new Blob(['x']));
    fake.buffersCalls.length = 0;

    // Frames 20..29 sit in the same 20-frame (2 s) decode window.
    const first = await streamer.readPcmBlock(20, 5);
    const second = await streamer.readPcmBlock(25, 5);

    expect(fake.buffersCalls).toEqual([[2, 4]]);
    expect(Array.from(first![0])).toEqual([20, 21, 22, 23, 24]);
    expect(Array.from(second![0])).toEqual([25, 26, 27, 28, 29]);
    expect(Array.from(second![1])).toEqual([-25, -26, -27, -28, -29]);

    // Crossing into the next window decodes that window once too.
    const next = await streamer.readPcmBlock(40, 5);
    expect(fake.buffersCalls).toEqual([
      [2, 4],
      [4, 6],
    ]);
    expect(Array.from(next![0])).toEqual([40, 41, 42, 43, 44]);
  });

  it('borrows the shared engine decode context and never closes it', async () => {
    const decodeAudioData = jest.fn().mockResolvedValue(fakeBuffer([new Float32Array(4)], 8000));
    const engineContext: any = {
      state: 'running',
      decodeAudioData,
      close: jest.fn(),
    };
    const lease = { context: engineContext, owned: false };
    const auxAudio = {
      acquireContext: jest.fn(() => lease),
      releaseContext: jest.fn(),
    };
    const streamer = new SampleStreamer({ auxAudio, maxResidentSeconds: 2 });
    // A RIFF tag with no parsed header takes the chunk decode path instead of
    // the synchronous raw-PCM window path.
    const bytes = new Uint8Array(64);
    bytes.set([0x52, 0x49, 0x46, 0x46]);
    streamer.attachSource('blob:chunk', bytes.buffer, 8000, 1);

    streamer.setPlayhead(0);

    expect(auxAudio.acquireContext).toHaveBeenCalledWith('playback');
    expect(engineContext.decodeAudioData).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(streamer.getResidentBuffer()?.duration).toBeCloseTo(4 / 8000, 6);

    streamer.destroy();
    expect(auxAudio.releaseContext).toHaveBeenCalledWith(lease);
    expect(engineContext.close).not.toHaveBeenCalled();
  });

  it('disposes the compressed reader on detach and falls back cleanly on load failure', async () => {
    const fake = fakeCompressedSource({ duration: 8, sampleRate: 10 });
    const streamer = new SampleStreamer({
      maxResidentSeconds: 2,
      compressedSourceLoader: async () => fake.source,
    });
    await streamer.attachCompressedSource('blob:long.mp3', new Blob(['x']));
    streamer.detachSource();
    expect(fake.isDisposed()).toBe(true);
    expect(streamer.isAsyncWindowed()).toBe(false);
    expect(streamer.getDuration()).toBe(0);

    const failed = new SampleStreamer({
      compressedSourceLoader: async () => {
        throw new Error('unsupported codec');
      },
    });
    await expect(
      failed.attachCompressedSource('blob:bad.m4a', new Blob(['bad'])),
    ).resolves.toBe(false);
    expect(failed.getResidentBuffer()).toBeNull();
    expect(failed.getDuration()).toBe(0);
  });
});

describe('SampleStreamer AIFF sources', () => {
  it('streams bounded AIFF windows and converts big-endian samples', () => {
    const bytes = makeAiffBytes({
      sampleRate: 4,
      channels: 2,
      frames: 8,
      sampleAt: (channel, frame) => ((channel === 0 ? 1 : -1) * frame) / 32,
    });
    const streamer = new SampleStreamer({ maxResidentSeconds: 1 });

    expect(streamer.attachAiffSource('blob:aiff', bytes)).toBe(true);
    expect(streamer.isAsyncWindowed()).toBe(false);
    expect(streamer.getDuration()).toBe(2);
    expect(streamer.getSampleRate()).toBe(4);
    expect(streamer.getChannelCount()).toBe(2);

    streamer.setPlayhead(4);
    const window = streamer.getResidentBuffer()!;
    expect(window.numberOfChannels).toBe(2);
    expect(window.sampleRate).toBe(4);
    expect(window.duration).toBe(1);
    expect(window.getChannelData(0)[0]).toBeCloseTo(0.0625, 5);
    expect(window.getChannelData(1)[0]).toBeCloseTo(-0.0625, 5);
    expect(streamer.getResidentOffsetSeconds()).toBe(0.5);
  });

  it('captures the full AIFF source for project saving', async () => {
    const bytes = makeAiffBytes({
      sampleRate: 4,
      channels: 1,
      frames: 8,
      sampleAt: (_channel, frame) => frame / 32,
    });
    const streamer = new SampleStreamer({ maxResidentSeconds: 1 });
    streamer.attachAiffSource('blob:aiff', bytes);
    streamer.setPlayhead(0);

    const full = await streamer.captureFullBuffer();

    expect(full).toBeTruthy();
    expect(full!.length).toBe(8);
    expect(full!.duration).toBe(2);
    expect(full!.getChannelData(0)[7]).toBeCloseTo(7 / 32, 5);
    expect(streamer.getDuration()).toBe(2);
  });

  it.each(['NONE', 'twos'])(
    'streams big-endian AIFF-C %s samples',
    (compression) => {
      const bytes = makeAiffBytes({
        sampleRate: 4,
        channels: 2,
        frames: 8,
        aifcCompression: compression,
        sampleAt: (channel, frame) => ((channel === 0 ? 1 : -1) * frame) / 32,
      });
      const streamer = new SampleStreamer({ maxResidentSeconds: 1 });

      expect(streamer.attachAiffSource('blob:aifc', bytes)).toBe(true);
      expect(streamer.getDuration()).toBe(2);
      streamer.setPlayhead(4);
      const window = streamer.getResidentBuffer()!;
      expect(window.getChannelData(0)[0]).toBeCloseTo(0.0625, 5);
      expect(window.getChannelData(1)[0]).toBeCloseTo(-0.0625, 5);
    },
  );

  it.each([8, 16, 24, 32])(
    'decodes little-endian AIFF-C sowt %i-bit samples',
    (bitsPerSample) => {
      const bytes = makeAiffBytes({
        sampleRate: 4,
        channels: 2,
        frames: 4,
        bitsPerSample,
        aifcCompression: 'sowt',
        littleEndian: true,
        sampleAt: (channel) => (channel === 0 ? 0.25 : -0.125),
      });
      const streamer = new SampleStreamer();

      expect(streamer.attachAiffSource('blob:aifc', bytes)).toBe(true);
      streamer.setPlayhead(0);
      const window = streamer.getResidentBuffer()!;
      expect(window.getChannelData(0)[0]).toBeCloseTo(0.25, 2);
      expect(window.getChannelData(1)[0]).toBeCloseTo(-0.125, 2);
    },
  );

  it.each([
    { compression: 'fl32', bits: 32 },
    { compression: 'FL32', bits: 32 },
    { compression: 'fl64', bits: 64 },
    { compression: 'FL64', bits: 64 },
  ])('decodes AIFF-C $compression float samples', ({ compression, bits }) => {
    const bytes = makeAiffBytes({
      sampleRate: 4,
      channels: 2,
      frames: 4,
      bitsPerSample: bits,
      aifcCompression: compression,
      float: true,
      sampleAt: (channel, frame) =>
        (channel === 0 ? 0.375 : -0.125) + frame * 0.0625,
    });
    const streamer = new SampleStreamer();

    expect(streamer.attachAiffSource('blob:aifc', bytes)).toBe(true);
    expect(streamer.getDuration()).toBe(1);
    streamer.setPlayhead(0);
    const window = streamer.getResidentBuffer()!;
    expect(window.getChannelData(0)[0]).toBeCloseTo(0.375, 5);
    expect(window.getChannelData(1)[0]).toBeCloseTo(-0.125, 5);
    expect(window.getChannelData(0)[3]).toBeCloseTo(0.5625, 5);
  });

  it('attaches an AIFF Blob and decodes bounded windows without a full copy', async () => {
    const bytes = makeAiffBytes({
      sampleRate: 8000,
      channels: 1,
      frames: 8 * 8000,
      sampleAt: () => 0.375,
    });
    const slices: Array<[number, number]> = [];
    const fullRead = jest.fn(async () => {
      throw new Error('full AIFF read must not run');
    });
    const blob = {
      size: bytes.byteLength,
      slice(start = 0, end = bytes.byteLength) {
        const from = Math.max(0, Math.min(bytes.byteLength, start));
        const to = Math.max(from, Math.min(bytes.byteLength, end));
        slices.push([from, to]);
        const part = new Uint8Array(bytes, from, to - from);
        return {
          size: part.byteLength,
          arrayBuffer: async () =>
            part.buffer.slice(
              part.byteOffset,
              part.byteOffset + part.byteLength,
            ),
        };
      },
      arrayBuffer: fullRead,
    } as unknown as Blob;
    const streamer = new SampleStreamer({ maxResidentSeconds: 2 });

    expect(await streamer.attachAiffBlobSource('blob:aiff', blob)).toBe(true);
    expect(fullRead).not.toHaveBeenCalled();
    expect(slices.length).toBeGreaterThan(0);
    expect(streamer.isAsyncWindowed()).toBe(true);
    expect(streamer.getDuration()).toBeCloseTo(8, 3);
    const middle = await streamer.prepareWindowAt(2.5 * 8000);
    expect(middle).toBeTruthy();
    expect(streamer.getResidentStartSeconds()).toBeCloseTo(2, 3);
    expect(middle!.getChannelData(0)[0]).toBeCloseTo(0.375, 3);
    streamer.destroy();
  });

  it('rejects a compressed AIFF-C file so the caller can fall back', () => {
    const bytes = makeAiffBytes({
      sampleRate: 4,
      channels: 1,
      frames: 8,
      aifcCompression: 'ima4',
      sampleAt: () => 0,
    });
    const streamer = new SampleStreamer();

    expect(streamer.attachAiffSource('blob:compressed.aifc', bytes)).toBe(false);
    expect(streamer.getDuration()).toBe(0);
  });
});

function makeWavBlobWithGuardedFullRead(
  channels: number[][],
  sampleRate: number,
): { blob: Blob; fullRead: jest.Mock; slices: Array<[number, number]> } {
  const frames = channels[0]?.length ?? 0;
  const channelCount = channels.length;
  const blockAlign = channelCount * 2;
  const dataBytes = frames * blockAlign;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };
  tag(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channelCount; channel++) {
      const sample = Math.max(-1, Math.min(1, channels[channel][frame] ?? 0));
      const value = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      view.setInt16(offset, value, true);
      offset += 2;
    }
  }
  const slices: Array<[number, number]> = [];
  const fullRead = jest.fn(async () => {
    throw new Error('full blob read must not run');
  });
  const blob = {
    size: bytes.byteLength,
    slice(start = 0, end = bytes.byteLength) {
      const from = Math.max(0, Math.min(bytes.byteLength, start));
      const to = Math.max(from, Math.min(bytes.byteLength, end));
      slices.push([from, to]);
      const part = bytes.slice(from, to);
      return {
        size: part.byteLength,
        arrayBuffer: async () =>
          part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength),
      };
    },
    arrayBuffer: fullRead,
  } as unknown as Blob;
  return { blob, fullRead, slices };
}

describe('SampleStreamer Blob-backed WAV windows', () => {
  it('opens a long WAV from bounded Blob slices without a full arrayBuffer copy', async () => {
    const sampleRate = 8_000;
    const frames = sampleRate * 60;
    const left = new Array<number>(frames).fill(0.25);
    const { blob, fullRead, slices } = makeWavBlobWithGuardedFullRead(
      [left],
      sampleRate,
    );

    const streamer = await createWavSampleStreamer(blob, {
      maxResidentSeconds: 2,
    });

    expect(streamer).toBeTruthy();
    expect(fullRead).not.toHaveBeenCalled();
    expect(slices.length).toBeGreaterThan(0);
    expect(
      Math.max(...slices.map(([from, to]) => to - from)),
    ).toBeLessThanOrEqual(1024 * 1024);
    expect(streamer!.isAsyncWindowed()).toBe(true);
    expect(streamer!.getSampleRate()).toBe(sampleRate);
    expect(streamer!.getChannelCount()).toBe(1);
    expect(streamer!.getDuration()).toBeCloseTo(60, 3);
    const first = streamer!.getResidentBuffer()!;
    expect(first.duration).toBeCloseTo(2, 2);
    expect(first.getChannelData(0)[0]).toBeCloseTo(0.25, 2);

    const middle = await streamer!.prepareWindowAt(2.5 * sampleRate);
    expect(middle).toBeTruthy();
    expect(streamer!.getResidentStartSeconds()).toBeCloseTo(2, 3);
    expect(middle!.duration).toBeCloseTo(2, 2);
    expect(middle!.getChannelData(0)[0]).toBeCloseTo(0.25, 2);
    expect((streamer as any).pcmBlob.cache.size).toBeLessThanOrEqual(2);

    const full = await streamer!.captureFullBuffer();
    expect(full?.duration).toBeCloseTo(60, 3);
    expect(full?.getChannelData(0)[frames - 1]).toBeCloseTo(0.25, 2);
    streamer!.destroy();
  });

  it('rejects a non-WAV Blob without copying the full file bytes', async () => {
    const bytes = new TextEncoder().encode('OggS-not-a-wav-file');
    const fullRead = jest.fn(async () => bytes.slice().buffer);
    const blob = {
      size: bytes.byteLength,
      slice(start = 0, end = bytes.byteLength) {
        const from = Math.max(0, Math.min(bytes.byteLength, start));
        const to = Math.max(from, Math.min(bytes.byteLength, end));
        const part = bytes.slice(from, to);
        return {
          size: part.byteLength,
          arrayBuffer: async () =>
            part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength),
        };
      },
      arrayBuffer: fullRead,
    } as unknown as Blob;

    await expect(createWavSampleStreamer(blob)).resolves.toBeNull();
    expect(fullRead).not.toHaveBeenCalled();
  });
});

describe('createBlobSampleStreamer', () => {
  function blobFromBytes(bytes: ArrayBuffer): {
    blob: Blob;
    fullRead: jest.Mock;
  } {
    const fullRead = jest.fn(async () => bytes.slice(0));
    const blob = {
      size: bytes.byteLength,
      slice(start = 0, end = bytes.byteLength) {
        const from = Math.max(0, Math.min(bytes.byteLength, start));
        const to = Math.max(from, Math.min(bytes.byteLength, end));
        return {
          size: to - from,
          arrayBuffer: async () => bytes.slice(from, to),
        };
      },
      arrayBuffer: fullRead,
    } as unknown as Blob;
    return { blob, fullRead };
  }

  it('opens a WAV Blob through bounded slices', async () => {
    const { blob, fullRead } = makeWavBlobWithGuardedFullRead(
      [new Array(8000).fill(0.25)],
      8000,
    );

    const streamer = await createBlobSampleStreamer(blob, {
      maxResidentSeconds: 2,
    });

    expect(streamer).toBeTruthy();
    expect(streamer!.isAsyncWindowed()).toBe(true);
    expect(streamer!.getDuration()).toBeCloseTo(1, 3);
    expect(streamer!.getSampleRate()).toBe(8000);
    expect(fullRead).not.toHaveBeenCalled();
    streamer!.destroy();
  });

  it('opens an AIFF Blob through bounded slices', async () => {
    const bytes = makeAiffBytes({
      sampleRate: 8000,
      channels: 1,
      frames: 8000,
      sampleAt: () => 0.25,
    });
    const { blob, fullRead } = blobFromBytes(bytes);

    const streamer = await createBlobSampleStreamer(blob, {
      maxResidentSeconds: 2,
    });

    expect(streamer).toBeTruthy();
    expect(streamer!.isAsyncWindowed()).toBe(true);
    expect(streamer!.getDuration()).toBeCloseTo(1, 3);
    expect(streamer!.getSampleRate()).toBe(8000);
    expect(streamer!.getResidentBuffer()?.getChannelData(0)[0]).toBeCloseTo(
      0.25,
      3,
    );
    expect(fullRead).not.toHaveBeenCalled();
    streamer!.destroy();
  });

  it('opens a compressed Blob through bounded windows and disposes on destroy', async () => {
    const fake = fakeCompressedSource({ duration: 8, sampleRate: 10 });

    const streamer = await createBlobSampleStreamer(new Blob(['compressed']), {
      maxResidentSeconds: 2,
      compressedSourceLoader: async () => fake.source,
    });

    expect(streamer).toBeTruthy();
    expect(streamer!.isAsyncWindowed()).toBe(true);
    expect(streamer!.getDuration()).toBe(8);
    expect(streamer!.getSampleRate()).toBe(10);
    expect(streamer!.getResidentBuffer()?.duration).toBe(2);
    expect(fake.buffersCalls).toEqual([[0, 2]]);
    streamer!.destroy();
    expect(fake.isDisposed()).toBe(true);
  });

  it('returns null when no bounded reader can open the Blob', async () => {
    const streamer = await createBlobSampleStreamer(new Blob(['not-audio']), {
      compressedSourceLoader: async () => {
        throw new Error('unsupported codec');
      },
    });

    expect(streamer).toBeNull();
  });
});
