/**
 * Streamed take playback for the Vocal Suite audition.
 *
 * Playing an edited or recorded take used to copy the whole kept region into
 * one AudioBuffer. This player opens the take through the bounded readers and
 * schedules only a lookahead's worth of small chunks on the audio clock, so
 * the live memory is the scheduled chunks plus the read window. Chunk start
 * times stay on exact audio-context times, so sync with the backing track and
 * the song transport is unchanged. Formats no bounded reader can open return
 * `null` and the caller keeps its buffer fallback.
 */
import {
  openBoundedTakeSource,
  type BoundedTakeSource,
} from "./bounded-take-edit";

/** Minimal audio graph the player schedules against. */
export interface TakePlaybackContext {
  currentTime: number;
  createBuffer(
    channels: number,
    length: number,
    sampleRate: number,
  ): AudioBuffer;
  createBufferSource(): AudioBufferSourceNode;
}

export interface BoundedTakeRegionOptions {
  /** Node the chunks connect to (the audition gain). */
  destination: AudioNode;
  /** Audio-context time when the first chunk sounds. */
  startAt: number;
  /** Region of the take to play, in seconds from the take start. */
  startSeconds: number;
  durationSeconds: number;
  loop: boolean;
  /**
   * Silence before the region in every loop cycle, in seconds. The in-mix
   * pre-roll uses it so the loop wraps over the same pre-roll plus take span
   * as the transport loop.
   */
  cycleLeadSeconds?: number;
  /** Longest scheduled chunk in seconds (default 0.25 s). */
  chunkSeconds?: number;
  /** How far ahead of the clock chunks are scheduled (default 1.5 s). */
  lookaheadSeconds?: number;
  /** Called once when a non-looping region finishes on the audio clock. */
  onEnded?: () => void;
}

interface PlaybackSchedule {
  destination: AudioNode;
  startAt: number;
  startFrame: number;
  endFrame: number;
  loop: boolean;
  onEnded?: () => void;
  chunkFrames: number;
  lookaheadSeconds: number;
  cycleLeadSeconds: number;
  cyclePeriodSeconds: number;
  cycleIndex: number;
  sourcePos: number;
  nextTime: number;
}

const SCHEDULE_INTERVAL_MS = 100;

export class BoundedTakePlayer {
  readonly totalDurationSeconds: number;
  readonly sampleRate: number;
  readonly channels: number;

  private readonly source: BoundedTakeSource;
  private readonly ctx: TakePlaybackContext;
  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private schedule: PlaybackSchedule | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private pumping = false;
  private pumpQueued = false;
  private stopped = true;

  private constructor(source: BoundedTakeSource, ctx: TakePlaybackContext) {
    this.source = source;
    this.ctx = ctx;
    this.totalDurationSeconds = source.totalFrames / source.sampleRate;
    this.sampleRate = source.sampleRate;
    this.channels = source.channels;
  }

  /**
   * Open a take Blob for streamed audition. Returns null when no bounded
   * reader can open it or the take has no frames.
   */
  static async open(
    blob: Blob | null | undefined,
    ctx: TakePlaybackContext,
  ): Promise<BoundedTakePlayer | null> {
    const source = await openBoundedTakeSource(blob);
    if (!source) return null;
    if (
      !(source.sampleRate > 0) ||
      !(source.totalFrames > 0) ||
      !(source.channels > 0)
    ) {
      source.dispose();
      return null;
    }
    return new BoundedTakePlayer(source, ctx);
  }

  /** True while a motion is scheduled and not stopped. */
  isActive(): boolean {
    return !this.stopped && this.schedule !== null;
  }

  /**
   * Schedule the region on the audio clock. Returns false when the region is
   * empty after clamping.
   */
  start(options: BoundedTakeRegionOptions): boolean {
    if (!this.stopped) this.stop();
    const { source, ctx } = this;
    const totalFrames = source.totalFrames;
    const startFrame = Math.max(
      0,
      Math.min(
        totalFrames - 1,
        Math.floor(Math.max(0, options.startSeconds) * source.sampleRate),
      ),
    );
    const endFrame = Math.min(
      totalFrames,
      startFrame +
        Math.max(
          1,
          Math.round(Math.max(0, options.durationSeconds) * source.sampleRate),
        ),
    );
    if (!(startFrame >= 0) || endFrame <= startFrame) return false;

    const chunkSeconds = Math.max(0.02, options.chunkSeconds ?? 0.25);
    const lead = options.loop
      ? Math.max(0, options.cycleLeadSeconds ?? 0)
      : 0;
    const regionSeconds = (endFrame - startFrame) / source.sampleRate;
    this.schedule = {
      destination: options.destination,
      startAt: options.startAt,
      startFrame,
      endFrame,
      loop: options.loop,
      onEnded: options.onEnded,
      chunkFrames: Math.max(1, Math.round(chunkSeconds * source.sampleRate)),
      lookaheadSeconds: Math.max(0.05, options.lookaheadSeconds ?? 1.5),
      cycleLeadSeconds: lead,
      cyclePeriodSeconds: lead + regionSeconds,
      cycleIndex: 0,
      sourcePos: startFrame,
      nextTime: options.startAt + lead,
    };
    this.stopped = false;
    void this.pump();
    this.interval = setInterval(() => {
      void this.pump();
    }, SCHEDULE_INTERVAL_MS);
    return true;
  }

  /** Stop playback, cancel timers and release scheduled nodes. */
  stop(): void {
    this.stopped = true;
    this.schedule = null;
    this.clearTimers();
    for (const node of this.activeSources) {
      try {
        node.onended = null;
        node.stop();
      } catch {
        /* never started or already stopped */
      }
      try {
        node.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.activeSources.clear();
  }

  /** Stop playback and release the bounded reader. */
  dispose(): void {
    this.stop();
    this.source.dispose();
  }

  private clearTimers(): void {
    if (this.interval !== null) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this.endTimer !== null) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
  }

  private async pump(): Promise<void> {
    if (this.stopped || !this.schedule) return;
    if (this.pumping) {
      this.pumpQueued = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.pumpQueued = false;
        await this.pumpOnce();
      } while (this.pumpQueued && !this.stopped && this.schedule);
    } finally {
      this.pumping = false;
    }
  }

  private async pumpOnce(): Promise<void> {
    const schedule = this.schedule;
    if (!schedule || this.stopped) return;
    const { source, ctx } = this;
    const horizon = ctx.currentTime + schedule.lookaheadSeconds;

    while (
      !this.stopped &&
      this.schedule === schedule &&
      schedule.nextTime < horizon
    ) {
      if (schedule.sourcePos >= schedule.endFrame) {
        if (!schedule.loop) {
          this.armEndTimer(schedule);
          return;
        }
        schedule.cycleIndex += 1;
        schedule.sourcePos = schedule.startFrame;
        schedule.nextTime =
          schedule.startAt +
          schedule.cycleIndex * schedule.cyclePeriodSeconds +
          schedule.cycleLeadSeconds;
        continue;
      }

      const count = Math.min(
        schedule.chunkFrames,
        schedule.endFrame - schedule.sourcePos,
      );
      const channels = await source.readFrames(schedule.sourcePos, count);
      if (this.stopped || this.schedule !== schedule) return;
      if (!channels || channels.length !== source.channels) {
        this.finish(schedule);
        return;
      }

      try {
        const buffer = ctx.createBuffer(
          source.channels,
          count,
          source.sampleRate,
        );
        for (let channel = 0; channel < source.channels; channel++) {
          buffer.getChannelData(channel).set(channels[channel].subarray(0, count));
        }
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(schedule.destination);
        node.onended = () => {
          this.activeSources.delete(node);
        };
        node.start(schedule.nextTime);
        this.activeSources.add(node);
      } catch {
        this.finish(schedule);
        return;
      }
      schedule.nextTime += count / source.sampleRate;
      schedule.sourcePos += count;
    }

    if (
      !schedule.loop &&
      schedule.sourcePos >= schedule.endFrame &&
      this.endTimer === null
    ) {
      this.armEndTimer(schedule);
    }
  }

  private armEndTimer(schedule: PlaybackSchedule): void {
    if (this.endTimer !== null || this.stopped || this.schedule !== schedule) {
      return;
    }
    const checkEnd = () => {
      if (this.stopped || this.schedule !== schedule) return;
      // A wall-clock timer can fire before the audio clock reaches the end of
      // the last chunk. Finish only when the audio clock has passed it, so the
      // active source is never stopped early and the tail is not cut off.
      const remainingMs = (schedule.nextTime - this.ctx.currentTime) * 1000;
      if (remainingMs > 0) {
        this.endTimer = setTimeout(checkEnd, Math.max(1, remainingMs + 1));
        return;
      }
      this.endTimer = null;
      this.finish(schedule);
    };
    const delayMs = Math.max(
      0,
      (schedule.nextTime - this.ctx.currentTime) * 1000,
    );
    this.endTimer = setTimeout(checkEnd, delayMs);
  }

  private finish(schedule: PlaybackSchedule): void {
    if (this.stopped || this.schedule !== schedule) return;
    const ended = schedule.onEnded;
    this.stop();
    this.schedule = null;
    try {
      ended?.();
    } catch {
      /* listener errors must not break teardown */
    }
  }
}
