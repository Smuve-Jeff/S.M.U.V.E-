import { SampleStreamer } from '../sample-streamer.service';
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
