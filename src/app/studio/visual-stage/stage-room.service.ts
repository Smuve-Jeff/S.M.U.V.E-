import {
  Injectable,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
} from "@angular/core";
import { MusicManagerService } from "../../services/music-manager.service";
import { SocialNetworkingService } from "../../services/social-networking.service";
import { UserProfileService } from "../../services/user-profile.service";
import { AvatarDesignService } from "./avatar-design.service";
import { normalizeAvatarDesign } from "./avatar-design";
import {
  STAGE_MOOD_IDS,
  STAGE_MOVE_IDS,
  type StageMood,
  type StageMove,
  type StagePose,
  type StageRemoteArtist,
  type StageRoomPresence,
} from "./stage-room.types";
import {
  clampStagePose,
  sanitizeStagePose,
  type StagePoseInput,
} from "./stage-motion";

/** How often the artist re-publishes their position in the room. */
const HEARTBEAT_MS = 4_000;
/**
 * A peer that has not been heard from in this long has left the stage.
 *
 * Browsers throttle timers in hidden tabs (Chrome down to one wake per minute
 * once a tab has been backgrounded for a while), so a short window erased an
 * artist who was still in the room and only stepped away from the tab. The
 * server's explicit leave packet covers real departures; this is the fallback
 * for a lost one.
 */
const STALE_MS = 90_000;
const ROOM_CODE = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const MAX_CHAT = 280;

/**
 * The name peers see. A blank or whitespace-only name becomes ARTIST rather
 * than an empty row in the roster, on the way out and on the way in.
 */
const stageArtistName = (value: unknown): string => {
  const name = typeof value === "string" ? value.trim() : "";
  return (name || "ARTIST").slice(0, 40);
};

/**
 * The live-room layer behind the 3D stage.
 *
 * Joining a room is the existing socket room, so chat and history already
 * persist server-side. On top of it this service publishes a small presence
 * packet — the artist's avatar design, mood, gesture and the name of the
 * project they are working on — and keeps the roster of peers whose performers
 * stand on the stage. Audio is not streamed between rooms yet, so nothing here
 * claims to be listening to the host.
 *
 * Every packet is re-validated on the way in: a room is other people's input.
 */
@Injectable({ providedIn: "root" })
export class StageRoomService implements OnDestroy {
  private readonly social = inject(SocialNetworkingService);
  private readonly profile = inject(UserProfileService);
  private readonly avatars = inject(AvatarDesignService);
  private readonly music = inject(MusicManagerService);

  readonly joined = signal(false);
  readonly roomId = signal("");
  readonly artists = signal<StageRemoteArtist[]>([]);
  readonly hosting = signal(false);
  readonly nowPlayingTitle = signal("LIVE SET");
  readonly status = signal("");
  /** Room chat, owned by the social socket (persisted server-side). */
  readonly messages = this.social.roomMessages;

  /**
   * Last pose each peer sent, kept when the peer leaves the roster.
   *
   * A row rebuilt from presence alone has no position, so the performer used to
   * stand at the default ring spot until its next pose packet. Reusing the
   * last known pose places the row where the peer already stood.
   */
  private readonly lastPoses = new Map<string, StagePose>();
  /**
   * Newest sequence accepted per sending socket, keyed `userId:socketId`.
   *
   * One artist can have two tabs open, and each tab counts its poses on its
   * own. Comparing both tabs against one artist-wide number drops the slower
   * tab's moves, so ordering is kept per socket.
   */
  private readonly poseSeqs = new Map<string, number>();

  private readonly gesture = signal<StageMove>("wave");
  private readonly mood = signal<StageMood>("groove");
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;
  private unsubscribePose: (() => void) | null = null;
  private unsubscribePresenceResult: (() => void) | null = null;
  /** Guards the re-join retry so one stray leave cannot loop publishes. */
  private reasserting = false;
  /** Latest local pose; the component drives it every frame. */
  private localPose: StagePose = {
    x: 0,
    z: 0,
    heading: 0,
    speed: 0,
    seq: 0,
  };
  private poseSeq = 0;
  private gestureSeq = 0;
  private lastPoseSentAt = 0;
  private wasMoving = false;
  private readonly onVisible = (): void => {
    if (typeof document === "undefined" || document.visibilityState !== "visible") {
      return;
    }
    this.publish();
    // A hidden tab's heartbeat is throttled or stopped, so a peer may have
    // rebuilt this artist from presence alone; send the pose too or the
    // performer reappears at the default spot instead of where it stood.
    this.publishPose(true);
  };

  /** True while any peer is sharing their project. */
  readonly broadcast = computed(() => {
    return this.artists().find((artist) => artist.hosting) ?? null;
  });
  readonly peerCount = computed(() => this.artists().length);

  constructor() {
    this.unsubscribe = this.social.subscribeStageRoomPresence((event) =>
      this.receive(event),
    );
    this.unsubscribePose = this.social.subscribeStageRoomPose((event) =>
      this.receivePose(event),
    );
    // The server answers every presence packet. A "not-in-room" answer means a
    // stray leave cleared this artist's membership while the tab still thought
    // it was in the room.
    this.unsubscribePresenceResult = this.social.subscribeStagePresenceResult(
      (delivered, reason) => this.receivePublishResult(delivered, reason),
    );
    // A hidden tab's heartbeat is throttled; publish again the moment the
    // artist comes back so peers restore them without waiting for a tick.
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisible);
    }
    // A recovery that failed must not latch: once the socket comes back, the
    // next not-in-room answer gets a fresh re-join attempt.
    effect(() => {
      if (this.social.socketConnected()) this.reasserting = false;
    });
  }

  /** Join a room by code; returns false when the code is unusable. */
  join(raw: string): boolean {
    const roomId = String(raw ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-")
      .slice(0, 32);
    if (!ROOM_CODE.test(roomId)) {
      this.status.set("USE 3–32 LETTERS, NUMBERS, - OR _");
      return false;
    }
    if (this.joined()) this.leave(false);

    this.roomId.set(roomId);
    this.artists.set([]);
    this.lastPoses.clear();
    this.poseSeqs.clear();
    this.social.joinRoom(roomId);
    void this.social.loadRoomHistory(roomId);
    this.joined.set(true);
    this.status.set(`IN LIVE ROOM ${roomId.toUpperCase()}`);
    this.resetLocalPose();
    this.reasserting = false;
    this.publish();
    this.publishPose(true);
    this.startHeartbeat();
    return true;
  }

  /**
   * Leave the stage room. `announce` tells the room this artist is gone; it is
   * skipped when leaving only to switch rooms, where the join already removes
   * the old membership.
   */
  leave(announce = true): void {
    if (!this.joined()) return;
    this.stopHeartbeat();
    if (announce) this.social.leaveRoom();
    this.joined.set(false);
    this.hosting.set(false);
    this.artists.set([]);
    this.lastPoses.clear();
    this.poseSeqs.clear();
    this.roomId.set("");
    this.resetLocalPose();
    this.reasserting = false;
    this.status.set("LEFT THE LIVE ROOM");
  }

  /** Share (or stop sharing) the artist's current project with the room. */
  toggleHosting(): void {
    if (!this.joined()) return;
    this.hosting.update((value) => !value);
    this.status.set(
      this.hosting() ? "SHARING YOUR PROJECT" : "PROJECT SHARING STOPPED",
    );
    this.publish();
  }

  setNowPlayingTitle(title: string): void {
    this.nowPlayingTitle.set(String(title ?? "").slice(0, 60));
    if (this.hosting()) this.publish();
  }

  /** Announce a gesture so peers watch the move happen on their stage. */
  shareGesture(move: StageMove): void {
    this.gesture.set(move);
    this.gestureSeq += 1;
    if (this.joined()) this.publish();
  }

  /**
   * Drive the local artist's pose. Called every frame by the stage; packets are
   * throttled to ~8 Hz while walking and ~1 Hz at rest, with an immediate
   * packet when the artist stops so peers do not keep a walk cycle running.
   */
  setLocalPose(input: StagePoseInput, force = false): void {
    const bounded = clampStagePose(input);
    this.localPose = {
      ...this.localPose,
      ...bounded,
    };
    if (!this.joined()) return;
    const now = Date.now();
    const moving = bounded.speed > 0.05;
    const interval = moving ? 120 : 1_000;
    const justStopped = this.wasMoving && !moving;
    this.wasMoving = moving;
    if (!force && !justStopped && now - this.lastPoseSentAt < interval) {
      return;
    }
    this.publishPose(true);
  }

  /** The locally predicted pose, for tests and diagnostics. */
  getLocalPose(): StagePose {
    return { ...this.localPose };
  }

  setMood(mood: StageMood): void {
    this.mood.set(mood);
    if (this.joined()) this.publish();
  }

  sendChat(message: string): void {
    if (!this.joined()) return;
    const text = String(message ?? "").trim().slice(0, MAX_CHAT);
    if (!text) return;
    this.social.sendRoomMessage(this.roomId(), text);
  }

  /** Publish the artist's presence now (used on join and on every gesture). */
  publish(): void {
    if (!this.joined()) return;
    const user = this.profile.profile();
    const tempo = Math.round(this.music.engine.tempo());
    this.social.sendStageRoomPresence({
      artistName: stageArtistName(user.artistName),
      avatar: this.avatars.serialize(),
      gesture: this.gesture(),
      gestureSeq: this.gestureSeq,
      mood: this.mood(),
      hosting: this.hosting(),
      nowPlaying: this.hosting() ? this.nowPlayingTitle() || "LIVE SET" : undefined,
      bpm: Number.isFinite(tempo) ? tempo : undefined,
    });
  }

  ngOnDestroy(): void {
    this.stopHeartbeat();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribePose?.();
    this.unsubscribePose = null;
    this.unsubscribePresenceResult?.();
    this.unsubscribePresenceResult = null;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisible);
    }
  }

  /**
   * A presence packet that never landed. `not-in-room` is the stray-leave
   * case: the tab still shows the artist in the room, but the server dropped
   * their membership, so every heartbeat (and the pose with it) is discarded
   * and peers never see the performer again. Re-join once and republish.
   */
  private receivePublishResult(delivered: boolean, reason?: string): void {
    if (delivered) {
      this.reasserting = false;
      return;
    }
    if (reason !== "not-in-room" || this.reasserting || !this.joined()) return;
    const roomId = this.roomId();
    if (!roomId) return;
    this.reasserting = true;
    this.social.joinRoom(roomId);
    void this.social.loadRoomHistory(roomId);
    this.publish();
    this.publishPose(true);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeat = setInterval(() => {
      const now = Date.now();
      this.artists.update((artists) =>
        artists.filter((artist) => now - artist.lastSeen < STALE_MS),
      );
      this.publish();
      // Re-publish where the artist is standing, not just who they are. A peer
      // that lost this artist to a stray leave rebuilds the roster row from the
      // presence packet; without the pose the performer reappears at the
      // default spot until the artist happens to move again.
      this.publishPose(true);
    }, HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  /** Apply a validated presence packet from the server. */
  private receive(event: StageRoomPresence): void {
    if (!this.joined()) return;
    const userId = String(event?.userId ?? "");
    const me = String(this.profile.profile().id ?? "");
    if (!userId || userId === me) return;

    if (event.left) {
      this.artists.update((artists) =>
        artists.filter((artist) => artist.userId !== userId),
      );
      // A peer that comes back may restart its counters from zero, so forget
      // the sequence of every socket that artist had.
      for (const key of [...this.poseSeqs.keys()]) {
        if (key.startsWith(`${userId}:`)) this.poseSeqs.delete(key);
      }
      return;
    }

    const previous = this.artists().find((peer) => peer.userId === userId);
    const artist: StageRemoteArtist = {
      userId,
      artistName: stageArtistName(event.artistName),
      design: normalizeAvatarDesign(event.avatar),
      gesture: STAGE_MOVE_IDS.includes(event.gesture) ? event.gesture : "wave",
      gestureSeq: Number.isFinite(event.gestureSeq)
        ? Math.max(0, Math.trunc(Number(event.gestureSeq)))
        : 0,
      mood: STAGE_MOOD_IDS.includes(event.mood) ? event.mood : "groove",
      hosting: event.hosting === true,
      nowPlaying:
        typeof event.nowPlaying === "string"
          ? event.nowPlaying.slice(0, 60)
          : undefined,
      bpm: Number.isFinite(event.bpm) ? Math.round(Number(event.bpm)) : undefined,
      pose: previous?.pose ?? this.lastPoses.get(userId),
      poseSeenAt: previous?.poseSeenAt,
      lastSeen: Date.now(),
    };

    this.artists.update((artists) => {
      const index = artists.findIndex((peer) => peer.userId === userId);
      if (index === -1) return [...artists, artist];
      const next = artists.slice();
      next[index] = artist;
      return next;
    });
  }

  /** Apply a validated position packet to an artist already in the roster. */
  private receivePose(event: StagePose): void {
    if (!this.joined()) return;
    const pose = sanitizeStagePose(event);
    const userId = String(pose?.userId ?? "");
    if (!pose || !userId) return;
    if (userId === String(this.profile.profile().id ?? "")) return;

    const current = this.artists().find((artist) => artist.userId === userId);
    if (this.isStalePose(pose, userId, current?.pose)) return;
    // Remember the position even when the row already left, so a rebroadcast
    // presence packet can place the rebuilt row where the peer stood.
    this.lastPoses.set(userId, pose);
    if (!current) return;
    this.artists.update((artists) => {
      const index = artists.findIndex((artist) => artist.userId === userId);
      if (index === -1) return artists;
      const next = artists.slice();
      next[index] = {
        ...current,
        pose,
        poseSeenAt: Date.now(),
        lastSeen: Date.now(),
      };
      return next;
    });
  }

  /**
   * Whether a pose arrived out of order. Packets stamped with a socket id are
   * ordered against that socket alone, so a second tab of the same artist is
   * not judged by the first tab's higher counter. Older relays without a
   * socket id fall back to the artist-wide sequence.
   */
  private isStalePose(
    pose: StagePose,
    userId: string,
    current?: StagePose,
  ): boolean {
    const socketId = pose.socketId;
    if (socketId) {
      const key = `${userId}:${socketId}`;
      const previous = this.poseSeqs.get(key);
      if (previous !== undefined && pose.seq <= previous) return true;
      this.poseSeqs.set(key, pose.seq);
      return false;
    }
    return Boolean(current && pose.seq <= current.seq);
  }

  private publishPose(force = false): void {
    if (!this.joined()) return;
    const now = Date.now();
    if (!force && now - this.lastPoseSentAt < 120) return;
    this.poseSeq = Math.max(now, this.poseSeq + 1);
    this.localPose.seq = this.poseSeq;
    this.lastPoseSentAt = now;
    this.social.sendStageRoomPose({
      ...this.localPose,
      gesture: this.gesture(),
      gestureSeq: this.gestureSeq,
    });
  }

  private resetLocalPose(): void {
    this.localPose = { x: 0, z: 0, heading: 0, speed: 0, seq: 0 };
    this.poseSeq = 0;
    this.lastPoseSentAt = 0;
    this.wasMoving = false;
  }
}
