import { BoundedTakePlayer } from "./bounded-take-player";
import { makeWavBlobFromChannels } from "../testing/mocks/wav-fixture";
import { openCompressedAudioSource } from "../services/compressed-audio-source";

jest.mock("../services/compressed-audio-source", () => ({
  openCompressedAudioSource: jest.fn(),
}));

const openCompressedMock = openCompressedAudioSource as jest.Mock;

function wavBlob(frames = 8000, sampleRate = 8000): Blob {
  const data = Array.from(
    { length: frames },
    (_, i) => Math.sin((i / sampleRate) * Math.PI * 2 * 220) * 0.3,
  );
  return makeWavBlobFromChannels([data], sampleRate);
}

function createMockContext(startTime = 0) {
  const sources: any[] = [];
  const buffers: { channels: number; length: number; sampleRate: number }[] =
    [];
  const ctx = {
    currentTime: startTime,
    createBuffer: jest.fn(
      (channels: number, length: number, sampleRate: number) => {
        buffers.push({ channels, length, sampleRate });
        const data = Array.from(
          { length: channels },
          () => new Float32Array(length),
        );
        return {
          numberOfChannels: channels,
          length,
          sampleRate,
          duration: length / sampleRate,
          getChannelData: (channel: number) => data[channel],
        };
      },
    ),
    createBufferSource: jest.fn(() => {
      const node = {
        buffer: null as any,
        onended: null as null | (() => void),
        connect: jest.fn(),
        start: jest.fn(),
        stop: jest.fn(),
        disconnect: jest.fn(),
      };
      sources.push(node);
      return node;
    }),
  };
  return { ctx, sources, buffers };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("BoundedTakePlayer", () => {
  afterEach(() => openCompressedMock.mockReset());

  it("returns null for blobs no bounded reader can open", async () => {
    const { ctx } = createMockContext();
    const player = await BoundedTakePlayer.open(
      new Blob([new Uint8Array([1, 2, 3])]),
      ctx as any,
    );
    expect(player).toBeNull();
    expect(ctx.createBuffer).not.toHaveBeenCalled();
  });

  it("schedules chunks on exact audio times instead of one region buffer", async () => {
    const { ctx, sources, buffers } = createMockContext();
    const player = await BoundedTakePlayer.open(wavBlob(), ctx as any);
    expect(player).not.toBeNull();
    expect(player!.totalDurationSeconds).toBeCloseTo(1, 3);
    expect(player!.sampleRate).toBe(8000);
    expect(player!.channels).toBe(1);

    const destination = { connect: jest.fn() } as any;
    const ended = jest.fn();
    // 0.25 s..0.75 s of a 1 s take at 8 kHz: 4000 frames.
    expect(
      player!.start({
        destination,
        startAt: 0.06,
        startSeconds: 0.25,
        durationSeconds: 0.5,
        loop: false,
        onEnded: ended,
      }),
    ).toBe(true);
    await flush();

    // 4000 frames in 0.25 s chunks (2000 frames) => two chunks.
    expect(buffers).toEqual([
      { channels: 1, length: 2000, sampleRate: 8000 },
      { channels: 1, length: 2000, sampleRate: 8000 },
    ]);
    expect(buffers.some((buffer) => buffer.length === 4000)).toBe(false);
    expect(sources).toHaveLength(2);
    expect(sources[0].start.mock.calls[0][0]).toBeCloseTo(0.06, 5);
    expect(sources[1].start.mock.calls[0][0]).toBeCloseTo(0.31, 5);
    expect(sources[0].connect).toHaveBeenCalledWith(destination);
    // The source carries the real samples from the kept region, not silence.
    expect(Array.from(sources[0].buffer.getChannelData(0)).some((v) => v !== 0)).toBe(
      true,
    );

    player!.stop();
    player!.dispose();
    expect(sources[0].stop).toHaveBeenCalled();
    expect(sources[1].stop).toHaveBeenCalled();
  });

  it("wraps looped cycles with the cycle lead silence and stops cleanly", async () => {
    const { ctx, sources } = createMockContext();
    ctx.currentTime = 0;
    const player = await BoundedTakePlayer.open(wavBlob(), ctx as any);
    expect(player).not.toBeNull();

    player!.start({
      destination: { connect: jest.fn() } as any,
      startAt: 0,
      startSeconds: 0,
      durationSeconds: 0.25,
      loop: true,
      cycleLeadSeconds: 0.5,
      lookaheadSeconds: 1.0,
    });
    await flush();

    // Region is 0.25 s and the loop cycle adds 0.5 s of lead, so each cycle is
    // 0.75 s. One chunk covers the region; the next cycle enters at 1.25 s,
    // beyond the 1 s lookahead, so only this cycle's chunk is scheduled.
    const times = sources.map((node) => node.start.mock.calls[0][0]);
    expect(times).toEqual([0.5]);

    // Advancing the clock past the cycle wrap schedules the next cycle's chunk
    // on the next lead boundary.
    ctx.currentTime = 0.4;
    (player as any).pump();
    await flush();
    const afterWrap = sources.map((node) => node.start.mock.calls[0][0]);
    expect(afterWrap).toEqual([0.5, 1.25]);

    player!.dispose();
    expect(sources[0].stop).toHaveBeenCalled();
  });

  it("calls onEnded once when a non-looping region finishes", async () => {
    jest.useFakeTimers();
    try {
      const { ctx } = createMockContext();
      ctx.currentTime = 0;
      const player = await BoundedTakePlayer.open(wavBlob(), ctx as any);
      expect(player).not.toBeNull();
      const ended = jest.fn();
      const flushMicrotasks = async () => {
        for (let i = 0; i < 20; i++) await Promise.resolve();
      };

      player!.start({
        destination: { connect: jest.fn() } as any,
        startAt: 0,
        startSeconds: 0,
        durationSeconds: 0.25,
        loop: false,
        onEnded: ended,
      });
      await flushMicrotasks();
      expect(ended).not.toHaveBeenCalled();

      ctx.currentTime = 0.25;
      jest.advanceTimersByTime(300);
      expect(ended).toHaveBeenCalledTimes(1);
      expect(player!.isActive()).toBe(false);
      player!.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not stop early when the wall timer fires before the audio clock end", async () => {
    jest.useFakeTimers();
    try {
      const { ctx, sources } = createMockContext();
      ctx.currentTime = 0;
      const player = await BoundedTakePlayer.open(wavBlob(), ctx as any);
      expect(player).not.toBeNull();
      const ended = jest.fn();
      const flushMicrotasks = async () => {
        for (let i = 0; i < 20; i++) await Promise.resolve();
      };

      player!.start({
        destination: { connect: jest.fn() } as any,
        startAt: 0,
        startSeconds: 0,
        durationSeconds: 0.25,
        loop: false,
        onEnded: ended,
      });
      await flushMicrotasks();

      // The timer fires on wall time, but the audio clock is only at 0.1 s.
      ctx.currentTime = 0.1;
      jest.advanceTimersByTime(300);
      expect(ended).not.toHaveBeenCalled();
      expect(player!.isActive()).toBe(true);
      expect(sources[0].stop).not.toHaveBeenCalled();

      ctx.currentTime = 0.25;
      jest.advanceTimersByTime(200);
      expect(ended).toHaveBeenCalledTimes(1);
      expect(player!.isActive()).toBe(false);
      player!.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it("streams a long compressed take across bounded windows without a full-take buffer", async () => {
    const { ctx, sources, buffers } = createMockContext();
    const sampleRate = 8000;
    const channels = 2;
    const duration = 60;
    const totalFrames = sampleRate * duration;
    const dispose = jest.fn();
    const requested: Array<[number, number]> = [];
    const compressedWindows = jest.fn(async function* (
      start: number,
      end: number,
    ) {
      requested.push([start, end]);
      let position = start;
      while (position < end - 1e-9) {
        const stop = Math.min(end, position + 4);
        const count = Math.round((stop - position) * sampleRate);
        const firstFrame = Math.round(position * sampleRate);
        const data = Array.from({ length: channels }, (_, channel) =>
          Float32Array.from(
            { length: count },
            (_, i) =>
              Math.sin(
                ((firstFrame + i) / sampleRate) *
                  Math.PI *
                  2 *
                  (220 + channel * 110),
              ) * 0.25,
          ),
        );
        yield {
          timestamp: position,
          duration: count / sampleRate,
          buffer: {
            numberOfChannels: channels,
            sampleRate,
            length: count,
            duration: count / sampleRate,
            getChannelData: (channel: number) => data[channel],
          } as unknown as AudioBuffer,
        };
        position = stop;
      }
    });
    openCompressedMock.mockResolvedValue({
      duration,
      sampleRate,
      channels,
      buffers: compressedWindows,
      dispose,
    });

    const player = await BoundedTakePlayer.open(
      new Blob([new Uint8Array(128)], { type: "audio/mpeg" }),
      ctx as any,
    );
    expect(player).not.toBeNull();
    expect(openCompressedMock).toHaveBeenCalledTimes(1);
    expect(player!.totalDurationSeconds).toBeCloseTo(duration, 3);
    expect(player!.sampleRate).toBe(sampleRate);
    expect(player!.channels).toBe(channels);

    // Play 2 s starting at 9.5 s: the 0.25 s chunks cross the 10 s bounded
    // decode window boundary.
    expect(
      player!.start({
        destination: { connect: jest.fn() } as any,
        startAt: 0.05,
        startSeconds: 9.5,
        durationSeconds: 2,
        loop: false,
      }),
    ).toBe(true);
    await flush();

    // Six 0.25 s chunks cover the 1.5 s lookahead; no chunk is the full take.
    expect(buffers).toHaveLength(6);
    expect(
      buffers.every(
        (buffer) =>
          buffer.channels === channels &&
          buffer.length === 2000 &&
          buffer.sampleRate === sampleRate,
      ),
    ).toBe(true);
    expect(
      buffers.some((buffer) => buffer.length >= totalFrames),
    ).toBe(false);
    const starts = sources.map((node) => node.start.mock.calls[0][0]);
    expect(starts[0]).toBeCloseTo(0.05, 5);
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i]).toBeGreaterThan(starts[i - 1]);
    }
    // The compressed reader was asked for bounded 10 s windows, one on each
    // side of the boundary, not for the whole 60 s take at once.
    expect(requested).toEqual([
      [0, 10],
      [10, 20],
    ]);
    expect(
      Array.from(sources[0].buffer.getChannelData(0)).some((v) => v !== 0),
    ).toBe(true);

    player!.stop();
    player!.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(sources[0].stop).toHaveBeenCalled();
  });
});
