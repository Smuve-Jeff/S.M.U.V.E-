import {
  Injectable,
  OnDestroy,
  computed,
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
  type StageRemoteArtist,
  type StageRoomPresence,
} from "./stage-room.types";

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

  private readonly gesture = signal<StageMove>("wave");
  private readonly mood = signal<StageMood>("groove");
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;
  private readonly onVisible = (): void => {
    if (typeof document === "undefined" || document.visibilityState !== "visible") {
      return;
    }
    this.publish();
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
    // A hidden tab's heartbeat is throttled; publish again the moment the
    // artist comes back so peers restore them without waiting for a tick.
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisible);
    }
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
    this.social.joinRoom(roomId);
    void this.social.loadRoomHistory(roomId);
    this.joined.set(true);
    this.status.set(`IN LIVE ROOM ${roomId.toUpperCase()}`);
    this.publish();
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
    this.roomId.set("");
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
    if (this.joined()) this.publish();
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
      artistName: (user.artistName || "ARTIST").slice(0, 40),
      avatar: this.avatars.serialize(),
      gesture: this.gesture(),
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
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisible);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeat = setInterval(() => {
      const now = Date.now();
      this.artists.update((artists) =>
        artists.filter((artist) => now - artist.lastSeen < STALE_MS),
      );
      this.publish();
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
      return;
    }

    const artist: StageRemoteArtist = {
      userId,
      artistName: String(event.artistName ?? "ARTIST").slice(0, 40),
      design: normalizeAvatarDesign(event.avatar),
      gesture: STAGE_MOVE_IDS.includes(event.gesture) ? event.gesture : "wave",
      mood: STAGE_MOOD_IDS.includes(event.mood) ? event.mood : "groove",
      hosting: event.hosting === true,
      nowPlaying:
        typeof event.nowPlaying === "string"
          ? event.nowPlaying.slice(0, 60)
          : undefined,
      bpm: Number.isFinite(event.bpm) ? Math.round(Number(event.bpm)) : undefined,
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
}
