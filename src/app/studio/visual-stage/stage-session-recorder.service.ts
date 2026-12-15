import { Injectable, computed, inject, signal } from "@angular/core";
import { SocialNetworkingService } from "../../services/social-networking.service";
import { StageRoomService } from "./stage-room.service";
import type { StageMove } from "./stage-room.types";

/** How often the recorder samples every performer on the floor. */
const SAMPLE_MS = 200;
/** Hard cap so a forgotten recording cannot exhaust memory on a phone. */
const MAX_FRAMES = 4_000;
const MAX_DURATION_MS = 10 * 60 * 1_000;
/** Replay runs at 30 fps when the browser has no animation frames. */
const REPLAY_FALLBACK_MS = 33;

export interface RecordedArtist {
  userId: string;
  artistName: string;
  x: number;
  z: number;
  heading: number;
  speed: number;
  gesture?: StageMove;
  gestureSeq?: number;
}

/** One performer sample with the time it was taken. */
interface TimedArtist extends RecordedArtist {
  t: number;
}

export interface RecordedFrame {
  /** Milliseconds since the recording started. */
  t: number;
  artists: RecordedArtist[];
}

export interface RecordedMessage {
  /** Milliseconds since the recording started. */
  t: number;
  fromUserId: string;
  fromUserName?: string;
  message: string;
  timestamp: number;
}

export interface StageSessionRecording {
  version: 1;
  roomId: string;
  startedAt: number;
  durationMs: number;
  frames: RecordedFrame[];
  messages: RecordedMessage[];
}

/**
 * Records what happens in a live stage room and plays the movement back.
 *
 * The frames are small roster snapshots taken five times a second: enough to
 * replay a performance, far less data than recording every pose packet. Chat
 * lines are recorded once each. Export writes a plain JSON file the artist can
 * keep or share; replay is local only and drives a performer through the same
 * stage the room uses.
 */
@Injectable({ providedIn: "root" })
export class StageSessionRecorderService {
  private readonly room = inject(StageRoomService);
  private readonly social = inject(SocialNetworkingService);

  readonly recording = signal(false);
  readonly replayRunning = signal(false);
  readonly frameCount = signal(0);
  readonly durationMs = signal(0);
  readonly hasRecording = signal(false);
  readonly replayMessage = signal("");
  /** Length of the recording being replayed, in milliseconds. */
  readonly replayDurationMs = signal(0);

  private timer: ReturnType<typeof setInterval> | null = null;
  private replayTimer: ReturnType<typeof setTimeout> | null = null;
  private replayFrame: number | null = null;
  private startedAt = 0;
  private roomId = "";
  private frames: RecordedFrame[] = [];
  private messages: RecordedMessage[] = [];
  private seenMessages = new Set<string>();
  private recordingResult: StageSessionRecording | null = null;
  private replayStartedAt = 0;
  private readonly replayClock = signal(0);
  /** Per-performer samples, sorted by time, built lazily for replay. */
  private samplesByUser = new Map<string, TimedArtist[]>();

  /** Chat lines that have already played, newest last. */
  readonly replayMessages = computed<RecordedMessage[]>(() => {
    if (!this.replayRunning()) return [];
    const clock = this.replayClock();
    return this.recordingResult?.messages.filter((entry) => entry.t <= clock) ?? [];
  });

  /** Start recording the current room. Returns false when it cannot start. */
  start(): boolean {
    if (this.recording()) return false;
    if (!this.room.joined()) {
      this.replayMessage.set("JOIN A ROOM TO RECORD");
      return false;
    }
    this.endReplay();
    this.startedAt = Date.now();
    this.roomId = this.room.roomId();
    this.frames = [];
    this.messages = [];
    this.seenMessages = new Set();
    this.recordingResult = null;
    this.samplesByUser = new Map();
    this.frameCount.set(0);
    this.durationMs.set(0);
    this.replayDurationMs.set(0);
    this.hasRecording.set(false);
    this.recording.set(true);
    this.replayMessage.set("RECORDING THIS ROOM");
    this.timer = setInterval(() => this.sample(), SAMPLE_MS);
    return true;
  }

  /** Stop recording and keep what was captured. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.recording()) return;
    this.recording.set(false);
    this.endReplay();
    const duration = this.frames.length
      ? this.frames[this.frames.length - 1].t
      : 0;
    this.durationMs.set(duration);
    this.replayDurationMs.set(duration);
    if (this.frames.length > 0) {
      this.hasRecording.set(true);
      this.recordingResult = {
        version: 1,
        roomId: this.roomId,
        startedAt: this.startedAt,
        durationMs: duration,
        frames: this.frames,
        messages: this.messages,
      };
      this.replayMessage.set(
        `RECORDED ${this.frames.length} FRAMES · ${formatDuration(duration)}`,
      );
    } else {
      this.replayMessage.set("NOTHING RECORDED");
    }
  }

  /** Download the last recording as JSON. */
  exportRecording(): void {
    const result = this.recordingResult;
    if (!result || typeof document === "undefined") return;
    const blob = new Blob([JSON.stringify(result)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `smuve-stage-${result.roomId || "room"}-${result.startedAt}.json`;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  /** Replay the last recording on the local stage. */
  beginReplay(): boolean {
    const result = this.recordingResult;
    if (!result || result.frames.length === 0 || !this.room.joined()) {
      this.replayMessage.set("NOTHING TO REPLAY");
      return false;
    }
    if (this.replayRunning()) return true;
    this.buildSamples();
    this.replayStartedAt = Date.now();
    this.replayClock.set(0);
    this.replayRunning.set(true);
    this.replayMessage.set("REPLAYING THIS ROOM");
    this.runReplayLoop();
    return true;
  }

  /** Stop the replay and return to the live room. */
  endReplay(): void {
    if (this.replayFrame !== null) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.replayFrame);
      }
      this.replayFrame = null;
    }
    if (this.replayTimer) {
      clearTimeout(this.replayTimer);
      this.replayTimer = null;
    }
    if (this.replayRunning()) {
      this.replayRunning.set(false);
      this.replayMessage.set("REPLAY ENDED");
    }
    this.replayClock.set(0);
  }

  /** Current position in the replay, in milliseconds. */
  replayNow(): number {
    return this.replayClock();
  }

  /**
   * The replayed pose for one performer at `nowMs`, interpolated between the
   * two recorded samples around it. Loops when the recording ends.
   */
  poseAt(
    userId: string,
    nowMs: number,
  ): {
    x: number;
    z: number;
    heading: number;
    speed: number;
    gesture?: StageMove;
    gestureSeq?: number;
  } | null {
    if (!this.recordingResult) return null;
    let samples = this.samplesByUser.get(userId);
    if (!samples) {
      this.buildSamples();
      samples = this.samplesByUser.get(userId);
    }
    if (!samples || samples.length === 0) return null;
    const duration = this.recordingResult.durationMs;
    const at = Number.isFinite(nowMs) ? Math.max(0, nowMs) : 0;
    const clock = duration > 0 ? at % duration : 0;
    const upper = upperBound(samples, clock);
    if (upper <= 0) {
      const first = samples[0];
      return {
        x: first.x,
        z: first.z,
        heading: first.heading,
        speed: first.speed,
        gesture: first.gesture,
        gestureSeq: first.gestureSeq,
      };
    }
    if (upper >= samples.length) {
      const last = samples[samples.length - 1];
      return {
        x: last.x,
        z: last.z,
        heading: last.heading,
        speed: last.speed,
        gesture: last.gesture,
        gestureSeq: last.gestureSeq,
      };
    }
    const from = samples[upper - 1];
    const to = samples[upper];
    const span = Math.max(1, to.t - from.t);
    const progress = Math.max(0, Math.min(1, (clock - from.t) / span));
    return {
      x: from.x + (to.x - from.x) * progress,
      z: from.z + (to.z - from.z) * progress,
      heading: from.heading + shortestTurn(from.heading, to.heading) * progress,
      speed: from.speed + (to.speed - from.speed) * progress,
      gesture: to.gesture,
      gestureSeq: to.gestureSeq,
    };
  }

  private sample(): void {
    if (!this.recording()) return;
    // Leaving the room ends the take; the component also calls stop().
    if (!this.room.joined()) {
      this.stop();
      return;
    }
    const elapsed = Date.now() - this.startedAt;
    if (elapsed >= MAX_DURATION_MS || this.frames.length >= MAX_FRAMES) {
      this.stop();
      return;
    }

    const artists: RecordedArtist[] = [];
    for (const artist of this.room.artists()) {
      const pose = artist.pose;
      if (!pose) continue;
      artists.push({
        userId: artist.userId,
        artistName: artist.artistName,
        x: pose.x,
        z: pose.z,
        heading: pose.heading,
        speed: pose.speed,
        gesture: pose.gesture ?? artist.gesture,
        gestureSeq: pose.gestureSeq ?? artist.gestureSeq,
      });
    }
    if (artists.length > 0) {
      this.frames.push({ t: elapsed, artists });
      this.frameCount.set(this.frames.length);
    }

    for (const message of this.social.roomMessages()) {
      const key = `${message.timestamp}:${message.fromUserId}:${message.message}`;
      if (this.seenMessages.has(key)) continue;
      this.seenMessages.add(key);
      this.messages.push({
        t: Math.max(0, Date.now() - this.startedAt),
        fromUserId: String(message.fromUserId ?? ""),
        fromUserName: message.fromUserName,
        message: String(message.message ?? "").slice(0, 280),
        timestamp: Number(message.timestamp) || 0,
      });
    }
  }

  private runReplayLoop = (): void => {
    if (!this.replayRunning()) return;
    const duration = this.replayDurationMs();
    const elapsed = Math.max(0, Date.now() - this.replayStartedAt);
    this.replayClock.set(duration > 0 ? elapsed % duration : 0);
    if (typeof requestAnimationFrame === "function") {
      this.replayFrame = requestAnimationFrame(this.runReplayLoop);
    } else {
      this.replayTimer = setTimeout(this.runReplayLoop, REPLAY_FALLBACK_MS);
    }
  };

  private buildSamples(): void {
    const samples = new Map<string, TimedArtist[]>();
    for (const frame of this.recordingResult?.frames ?? []) {
      for (const artist of frame.artists) {
        let list = samples.get(artist.userId);
        if (!list) {
          list = [];
          samples.set(artist.userId, list);
        }
        list.push({ ...artist, t: frame.t });
      }
    }
    this.samplesByUser = samples;
  }
}

/** Fold a turn into [-π, π] so replay never spins the long way. */
function shortestTurn(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

/** First index whose sample time is greater than `clock`. */
function upperBound(samples: readonly TimedArtist[], clock: number): number {
  let low = 0;
  let high = samples.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (samples[mid].t <= clock) low = mid + 1;
    else high = mid;
  }
  return low;
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
