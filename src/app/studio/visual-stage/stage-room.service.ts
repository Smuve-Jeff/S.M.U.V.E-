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
  type StageRoomBeat,
  type StageRoomListing,
  type StageRoomPresence,
  type StageRoomRole,
  type StageRoomState,
  type StageRoomStats,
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
/** One clock sample this often keeps the shared beat honest. */
const CLOCK_SAMPLE_MS = 10_000;
/** The beat readout updates ten times a second. */
const BEAT_SAMPLE_MS = 100;
/**
 * How long the tab that last moved owns the avatar.
 *
 * One artist can have two tabs open, and both publish positions. Without a
 * leader the observer applied whichever packet arrived last, so the performer
 * flickered between two spots. The tab that moved most recently keeps the
 * avatar; the other tab can take over once this window passes.
 */
const LEAD_HANDOVER_MS = 900;
const ROOM_CODE = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const MAX_CHAT = 280;
const MAX_RECENT_ROOMS = 5;
const LAST_ROOM_KEY = "smuve.stage.lastRoom";
const RECENT_ROOMS_KEY = "smuve.stage.recentRooms";
const FALLBACK_BPM = 120;

/**
 * The name peers see. A blank or whitespace-only name becomes ARTIST rather
 * than an empty row in the roster, on the way out and on the way in.
 */
const stageArtistName = (value: unknown): string => {
  const name = typeof value === "string" ? value.trim() : "";
  return (name || "ARTIST").slice(0, 40);
};

const readStored = (key: string): string => {
  try {
    return typeof localStorage === "undefined" ? "" : localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
};

const writeStored = (key: string, value: string): void => {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    /* Storage may be blocked; the room still works without memory. */
  }
};

const readRecentRooms = (): string[] => {
  try {
    const parsed = JSON.parse(readStored(RECENT_ROOMS_KEY) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string").slice(0, MAX_RECENT_ROOMS)
      : [];
  } catch {
    return [];
  }
};

/**
 * The live-room layer behind the 3D stage.
 *
 * Joining a room is the existing socket room, so chat and history already
 * persist server-side. On top of it this service publishes a small presence
 * packet — the artist's avatar design, mood, gesture and the name of the
 * project they are working on — and keeps the roster of peers whose performers
 * stand on the stage. The server owns the host, the lock, the mute list and the
 * audience marks; this service only mirrors them.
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

  /** Performer or watch-only; the server marks the audience sockets. */
  readonly role = signal<StageRoomRole>("performer");
  readonly audience = computed(() => this.role() === "audience");
  /** The server's view of this room: host, lock, muted artists, audience. */
  readonly roomState = signal<StageRoomState | null>(null);
  readonly locked = computed(() => this.roomState()?.locked === true);
  readonly isHost = computed(
    () =>
      Boolean(this.roomState()?.hostId) &&
      this.roomState()?.hostId === String(this.profile.profile().id ?? ""),
  );
  /** True when the host muted this artist's chat. */
  readonly muted = computed(() => {
    const me = String(this.profile.profile().id ?? "");
    return Boolean(me) && (this.roomState()?.muted ?? []).includes(me);
  });
  /** Public rooms anyone can enter, newest list from the server. */
  readonly rooms = signal<StageRoomListing[]>([]);
  /** Rooms this device joined before, newest first. */
  readonly recentRooms = signal<string[]>(readRecentRooms());
  /** Round trip and pose loss, measured on this tab. */
  readonly stats = signal<StageRoomStats>({
    rttMs: null,
    received: 0,
    applied: 0,
    dropped: 0,
  });
  /** The room's shared beat, so every tab dances on the same count. */
  readonly beat = signal<StageRoomBeat>({
    bpm: FALLBACK_BPM,
    phase: 0,
    synced: false,
  });
  /** A short line for screen readers when the roster changes. */
  readonly announcement = signal<{ text: string; at: number }>({
    text: "",
    at: 0,
  });
  /** True while the tab is in a room but the socket is down. */
  readonly reconnecting = computed(
    () => this.joined() && !this.social.socketConnected(),
  );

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
  /** Which socket currently owns each artist's avatar, and since when. */
  private readonly leadSockets = new Map<string, { socketId: string; at: number }>();

  private readonly gesture = signal<StageMove>("wave");
  private readonly mood = signal<StageMood>("groove");
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private beatTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;
  private unsubscribePose: (() => void) | null = null;
  private unsubscribePresenceResult: (() => void) | null = null;
  private unsubscribeState: (() => void) | null = null;
  private unsubscribeDenied: (() => void) | null = null;
  private unsubscribeRemoved: (() => void) | null = null;
  private unsubscribeMuted: (() => void) | null = null;
  /** Guards the re-join retry so one stray leave cannot loop publishes. */
  private reasserting = false;
  /** Difference between the server clock and this device, in ms. */
  private clockOffset = 0;
  /** Best round trip seen so far; drives the beat's synced flag. */
  private bestRtt: number | null = null;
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
    this.sampleClock();
  };

  /** True while any peer is sharing their project. */
  readonly broadcast = computed(() => {
    return this.artists().find((artist) => artist.hosting) ?? null;
  });
  readonly peerCount = computed(() => this.artists().length);
  /** Chat from artists this device has blocked is hidden. */
  readonly visibleMessages = computed(() => {
    const blocked = this.blockedIds();
    if (blocked.size === 0) return this.messages();
    return this.messages().filter(
      (message) => !blocked.has(String(message.fromUserId ?? "")),
    );
  });
  /** A link that opens this room once the stage is on screen. */
  readonly inviteLink = computed(() => this.buildInviteLink(this.roomId()));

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
    this.unsubscribeState = this.social.subscribeStageRoomState((state) =>
      this.receiveRoomState(state),
    );
    this.unsubscribeDenied = this.social.subscribeStageRoomDenied((event) =>
      this.receiveDenied(event),
    );
    this.unsubscribeRemoved = this.social.subscribeStageRoomRemoved(() =>
      this.receiveRemoved(),
    );
    this.unsubscribeMuted = this.social.subscribeStageRoomMuted((event) =>
      this.receiveMuted(event),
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
    // A reconnected socket has no seat. Re-seat the tab and republish the
    // identity and the standing pose, so a server restart does not leave the
    // artist missing from every peer roster until the next heartbeat.
    effect(() => {
      const connected = this.social.socketConnected();
      if (!connected || !this.joined()) return;
      const roomId = this.roomId();
      if (!roomId) return;
      this.social.joinRoom(roomId);
      if (this.audience()) this.social.setStageRoomMode(true);
      void this.social.loadRoomHistory(roomId);
      this.publish();
      this.publishPose(true);
      this.sampleClock();
    });
  }

  /** Join a room by code; returns false when the code is unusable. */
  join(raw: string, options: { audience?: boolean } = {}): boolean {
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
    this.leadSockets.clear();
    this.roomState.set(null);
    this.stats.set({ rttMs: null, received: 0, applied: 0, dropped: 0 });
    this.bestRtt = null;
    this.clockOffset = 0;
    this.beat.set({ bpm: FALLBACK_BPM, phase: 0, synced: false });
    this.role.set(options.audience ? "audience" : "performer");
    this.social.joinRoom(roomId);
    // The server processes join_room before this event on the same socket, so
    // the audience mark always lands on a seated socket.
    if (this.audience()) this.social.setStageRoomMode(true);
    void this.social.loadRoomHistory(roomId);
    this.joined.set(true);
    this.status.set(
      this.audience()
        ? `WATCHING LIVE ROOM ${roomId.toUpperCase()}`
        : `IN LIVE ROOM ${roomId.toUpperCase()}`,
    );
    this.resetLocalPose();
    this.reasserting = false;
    this.rememberRoom(roomId);
    this.publish();
    this.publishPose(true);
    this.startHeartbeat();
    this.startClock();
    return true;
  }

  /**
   * Join the last room this device was in, for a reload that lost the stage.
   * Returns false when there is nothing to resume or the code is unusable.
   */
  resumeLastRoom(): boolean {
    if (this.joined()) return false;
    const roomId = readStored(LAST_ROOM_KEY);
    if (!roomId || !ROOM_CODE.test(roomId)) return false;
    this.status.set("REJOINING YOUR LAST ROOM");
    return this.join(roomId);
  }

  /**
   * Leave the stage room. `announce` tells the room this artist is gone; it is
   * skipped when leaving only to switch rooms, where the join already removes
   * the old membership.
   */
  leave(announce = true): void {
    if (!this.joined()) return;
    this.stopTimers();
    if (announce) {
      this.social.leaveRoom();
      // An explicit leave forgets the room. A reload cannot call leave, so
      // the auto-rejoin still covers a lost tab without dragging an artist
      // back into a room they chose to leave.
      writeStored(LAST_ROOM_KEY, "");
    }
    this.joined.set(false);
    this.hosting.set(false);
    this.artists.set([]);
    this.lastPoses.clear();
    this.poseSeqs.clear();
    this.leadSockets.clear();
    this.roomState.set(null);
    this.role.set("performer");
    this.roomId.set("");
    this.stats.set({ rttMs: null, received: 0, applied: 0, dropped: 0 });
    this.bestRtt = null;
    this.clockOffset = 0;
    this.beat.set({ bpm: FALLBACK_BPM, phase: 0, synced: false });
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
    if (this.audience()) return;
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
    if (this.audience()) return;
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
    if (this.audience()) return;
    this.mood.set(mood);
    if (this.joined()) this.publish();
  }

  sendChat(message: string): void {
    if (!this.joined()) return;
    if (this.muted()) {
      this.status.set("THE HOST MUTED YOUR CHAT");
      return;
    }
    const text = String(message ?? "").trim().slice(0, MAX_CHAT);
    if (!text) return;
    this.social.sendRoomMessage(this.roomId(), text);
  }

  /** Watch the room without taking a spot on the stage floor. */
  setAudience(audience: boolean): void {
    if (!this.joined()) return;
    this.role.set(audience ? "audience" : "performer");
    this.social.setStageRoomMode(audience, (result) => {
      if (result?.ok === false) {
        this.role.set(audience ? "performer" : "audience");
        this.status.set("THE ROOM DID NOT CHANGE YOUR MODE");
        return;
      }
      this.status.set(
        audience ? "WATCHING THIS ROOM" : "PERFORMING IN THIS ROOM",
      );
      if (!audience) {
        this.resetLocalPose();
        this.publish();
        this.publishPose(true);
      }
    });
  }

  /** Refresh the public room list and this room's settings. */
  refreshRooms(): void {
    this.social.requestStageRoomInfo((info) => {
      this.rooms.set(Array.isArray(info.rooms) ? info.rooms : []);
      if (info.room && info.room.roomId === this.roomId()) {
        this.roomState.set(info.room);
      }
    });
  }

  /** Host only: close the room to new artists, or open it again. */
  setLocked(locked: boolean): void {
    this.social.setStageRoomLocked(locked, (result) => {
      this.status.set(
        result?.ok === false
          ? "ONLY THE HOST CAN LOCK THIS ROOM"
          : locked
            ? "ROOM LOCKED"
            : "ROOM OPEN",
      );
    });
  }

  /** Host only: stop or allow one artist's chat. */
  setMuted(userId: string, muted: boolean): void {
    const target = String(userId ?? "");
    if (!target) return;
    this.social.setStageRoomMuted(target, muted, (result) => {
      this.status.set(
        result?.ok === false
          ? "ONLY THE HOST CAN MUTE AN ARTIST"
          : muted
            ? "ARTIST MUTED"
            : "ARTIST UNMUTED",
      );
    });
  }

  /** Host only: remove one artist from the room. */
  removeArtist(userId: string): void {
    const target = String(userId ?? "");
    if (!target) return;
    this.social.removeStageRoomArtist(target, (result) => {
      this.status.set(
        result?.ok === false
          ? "ONLY THE HOST CAN REMOVE AN ARTIST"
          : "ARTIST REMOVED",
      );
    });
  }

  /** Copy the invite link to the clipboard. Returns false when blocked. */
  async copyInviteLink(): Promise<boolean> {
    const link = this.inviteLink();
    if (!link) return false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
        this.status.set("INVITE LINK COPIED");
        return true;
      }
    } catch {
      /* A blocked clipboard falls through to the readable link. */
    }
    this.status.set(link);
    return false;
  }

  /** True when this device has blocked the artist. */
  isBlocked(userId: string): boolean {
    return this.blockedIds().has(String(userId ?? ""));
  }

  /** Publish the artist's presence now (used on join and on every gesture). */
  publish(): void {
    if (!this.joined() || this.audience()) return;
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
    this.stopTimers();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribePose?.();
    this.unsubscribePose = null;
    this.unsubscribePresenceResult?.();
    this.unsubscribePresenceResult = null;
    this.unsubscribeState?.();
    this.unsubscribeState = null;
    this.unsubscribeDenied?.();
    this.unsubscribeDenied = null;
    this.unsubscribeRemoved?.();
    this.unsubscribeRemoved = null;
    this.unsubscribeMuted?.();
    this.unsubscribeMuted = null;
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
    if (this.audience()) this.social.setStageRoomMode(true);
    void this.social.loadRoomHistory(roomId);
    this.publish();
    this.publishPose(true);
    this.sampleClock();
  }

  private receiveRoomState(state: StageRoomState): void {
    if (!state || state.roomId !== this.roomId()) return;
    this.roomState.set({
      roomId: state.roomId,
      hostId: String(state.hostId ?? ""),
      locked: state.locked === true,
      muted: Array.isArray(state.muted) ? state.muted.map(String) : [],
      audience: Number.isFinite(state.audience) ? state.audience : 0,
    });
  }

  private receiveDenied(event: { roomId?: string; reason?: string }): void {
    if (!this.joined()) return;
    if (event?.roomId && event.roomId !== this.roomId()) return;
    const reason = event?.reason === "full" ? "ROOM IS FULL" : "ROOM IS LOCKED";
    this.leave();
    this.status.set(reason);
    this.announce(reason);
  }

  private receiveRemoved(): void {
    if (!this.joined()) return;
    this.leave();
    this.status.set("THE HOST REMOVED YOU FROM THE ROOM");
    this.announce("THE HOST REMOVED YOU FROM THE ROOM");
  }

  private receiveMuted(event: { roomId?: string; muted: boolean }): void {
    if (!this.joined()) return;
    if (event?.roomId && event.roomId !== this.roomId()) return;
    this.status.set(event?.muted ? "THE HOST MUTED YOUR CHAT" : "YOU CAN CHAT AGAIN");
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

  private startClock(): void {
    this.stopClock();
    this.sampleClock();
    this.clockTimer = setInterval(() => this.sampleClock(), CLOCK_SAMPLE_MS);
    this.updateBeat();
    this.beatTimer = setInterval(() => this.updateBeat(), BEAT_SAMPLE_MS);
  }

  private stopClock(): void {
    if (this.clockTimer) clearInterval(this.clockTimer);
    if (this.beatTimer) clearInterval(this.beatTimer);
    this.clockTimer = null;
    this.beatTimer = null;
  }

  private stopTimers(): void {
    this.stopHeartbeat();
    this.stopClock();
  }

  /** Take one clock sample; keep the offset from the fastest reply. */
  private sampleClock(): void {
    if (!this.joined()) return;
    this.social.requestStageClock(({ rttMs }) => {
      if (!this.joined() || !Number.isFinite(rttMs)) return;
      // requestStageClock stores the offset from the same sample; accept it
      // only when it came back faster than the best one so far.
      if (this.bestRtt !== null && rttMs >= this.bestRtt) {
        this.setStats({ rttMs: Math.round(this.bestRtt) });
        return;
      }
      this.bestRtt = rttMs;
      this.clockOffset = this.social.stageClockOffset;
      this.setStats({ rttMs: Math.round(rttMs) });
      this.updateBeat();
    });
  }

  /** The server's current time, from the sampled clock offset. */
  serverNow(): number {
    return Date.now() + this.clockOffset;
  }

  /** Continuous position in beats on the shared clock. */
  beatPosition(): number {
    const bpm = this.beat().bpm;
    const beatsPerSecond = Math.max(1, bpm) / 60;
    return (this.serverNow() / 1000) * beatsPerSecond;
  }

  private updateBeat(): void {
    if (!this.joined()) return;
    const bpm = this.roomBpm();
    const synced = this.bestRtt !== null;
    const beatMs = 60_000 / Math.max(1, bpm);
    const phase = synced
      ? ((this.serverNow() % beatMs) + beatMs) % beatMs / beatMs
      : 0;
    const current = this.beat();
    if (current.bpm === bpm && current.synced === synced && Math.abs(current.phase - phase) < 0.002) {
      return;
    }
    this.beat.set({ bpm, phase, synced });
  }

  /** The host's tempo when one is known, else this tab's tempo. */
  private roomBpm(): number {
    const state = this.roomState();
    const host = state?.hostId
      ? this.artists().find((artist) => artist.userId === state.hostId)
      : undefined;
    if (host?.bpm) return Math.max(30, Math.min(300, Math.round(host.bpm)));
    const hosted = this.broadcast();
    if (hosted?.bpm) return Math.max(30, Math.min(300, Math.round(hosted.bpm)));
    const tempo = Math.round(this.music.engine.tempo());
    return Number.isFinite(tempo) && tempo > 0 ? tempo : FALLBACK_BPM;
  }

  private setStats(patch: Partial<StageRoomStats>): void {
    this.stats.update((stats) => ({ ...stats, ...patch }));
  }

  private announce(text: string): void {
    if (!text) return;
    this.announcement.set({ text, at: Date.now() });
  }

  private rememberRoom(roomId: string): void {
    writeStored(LAST_ROOM_KEY, roomId);
    const recent = [roomId, ...this.recentRooms().filter((room) => room !== roomId)]
      .slice(0, MAX_RECENT_ROOMS);
    this.recentRooms.set(recent);
    writeStored(RECENT_ROOMS_KEY, JSON.stringify(recent));
  }

  private blockedIds(): Set<string> {
    const blocked = this.social.blockedUsers?.() ?? [];
    return new Set(blocked.map((user) => String(user?.userId ?? "")));
  }

  private buildInviteLink(roomId: string): string {
    if (!roomId) return "";
    const origin =
      typeof location !== "undefined" && location.origin
        ? location.origin
        : "https://smuvejeffpresents.com";
    const path =
      typeof location !== "undefined" && location.pathname
        ? location.pathname
        : "/studio";
    const studioPath = path.includes("/studio") ? path : "/studio";
    return `${origin}${studioPath}?view=performance&room=${encodeURIComponent(roomId)}`;
  }

  /** Apply a validated presence packet from the server. */
  private receive(event: StageRoomPresence): void {
    if (!this.joined()) return;
    const userId = String(event?.userId ?? "");
    const me = String(this.profile.profile().id ?? "");
    if (!userId || userId === me) return;

    if (this.blockedIds().has(userId)) {
      // A blocked artist is hidden entirely; dropping the row also removes a
      // performer that was already on the floor.
      this.artists.update((artists) =>
        artists.filter((artist) => artist.userId !== userId),
      );
      for (const key of [...this.poseSeqs.keys()]) {
        if (key.startsWith(`${userId}:`)) this.poseSeqs.delete(key);
      }
      this.leadSockets.delete(userId);
      return;
    }

    if (event.left) {
      const leaving = this.artists().find((artist) => artist.userId === userId);
      this.artists.update((artists) =>
        artists.filter((artist) => artist.userId !== userId),
      );
      // A peer that comes back may restart its counters from zero, so forget
      // the sequence of every socket that artist had.
      for (const key of [...this.poseSeqs.keys()]) {
        if (key.startsWith(`${userId}:`)) this.poseSeqs.delete(key);
      }
      this.leadSockets.delete(userId);
      if (leaving) this.announce(`${leaving.artistName} LEFT THE STAGE`);
      return;
    }

    const previous = this.artists().find((peer) => peer.userId === userId);
    if (!previous) {
      this.announce(
        `${stageArtistName(event.artistName)} JOINED THE STAGE`,
      );
    }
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
    this.setStats({ received: this.stats().received + 1 });
    if (this.blockedIds().has(userId)) {
      this.setStats({ dropped: this.stats().dropped + 1 });
      return;
    }

    const current = this.artists().find((artist) => artist.userId === userId);
    if (this.isStalePose(pose, userId, current?.pose)) {
      this.setStats({ dropped: this.stats().dropped + 1 });
      return;
    }
    // Remember the position even when the row already left, so a rebroadcast
    // presence packet can place the rebuilt row where the peer stood.
    this.lastPoses.set(userId, pose);
    this.setStats({ applied: this.stats().applied + 1 });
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
   * Whether a pose arrived out of order.
   *
   * Packets stamped with a socket id are ordered against that socket alone, so
   * a second tab of the same artist is not judged by the first tab's higher
   * counter. On top of that, the tab that moved most recently keeps the
   * avatar: a packet from the other tab is only accepted once the handover
   * window has passed, which stops the performer flickering between two spots.
   * Older relays without a socket id fall back to the artist-wide sequence.
   */
  private isStalePose(
    pose: StagePose,
    userId: string,
    current?: StagePose,
  ): boolean {
    const socketId = pose.socketId;
    if (!socketId) {
      return Boolean(current && pose.seq <= current.seq);
    }
    const key = `${userId}:${socketId}`;
    const previous = this.poseSeqs.get(key);
    if (previous !== undefined && pose.seq <= previous) return true;
    this.poseSeqs.set(key, pose.seq);

    const now = Date.now();
    const lead = this.leadSockets.get(userId);
    if (!lead) {
      this.leadSockets.set(userId, { socketId, at: now });
      return false;
    }
    if (lead.socketId !== socketId && now - lead.at < LEAD_HANDOVER_MS) {
      // A different tab of the same artist, too soon after the lead moved.
      return true;
    }
    this.leadSockets.set(userId, { socketId, at: now });
    return false;
  }

  private publishPose(force = false): void {
    if (!this.joined() || this.audience()) return;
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
