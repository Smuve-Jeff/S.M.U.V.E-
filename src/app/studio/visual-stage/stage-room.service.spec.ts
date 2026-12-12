import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MusicManagerService } from "../../services/music-manager.service";
import { SocialNetworkingService } from "../../services/social-networking.service";
import { UserProfileService } from "../../services/user-profile.service";
import { DEFAULT_AVATAR_DESIGN } from "./avatar-design";
import { AvatarDesignService } from "./avatar-design.service";
import { StageRoomService } from "./stage-room.service";
import type { StagePose, StageRoomPresence } from "./stage-room.types";

describe("StageRoomService", () => {
  const roomMessages = signal<any[]>([]);
  const socketConnected = signal(false);
  const blockedUsers = signal<any[]>([]);
  let presenceHandler: (event: StageRoomPresence) => void = () => undefined;
  let poseHandler: (event: StagePose) => void = () => undefined;
  let presenceResultHandler: (delivered: boolean, reason?: string) => void =
    () => undefined;
  let roomStateHandler: (state: any) => void = () => undefined;
  let deniedHandler: (event: { roomId?: string; reason?: string }) => void =
    () => undefined;
  let removedHandler: (event: { roomId?: string }) => void = () => undefined;
  let mutedHandler: (event: { roomId?: string; muted: boolean }) => void =
    () => undefined;
  const social = {
    roomMessages,
    socketConnected,
    blockedUsers,
    stageClockOffset: 40,
    joinRoom: jest.fn(),
    leaveRoom: jest.fn(),
    loadRoomHistory: jest.fn().mockResolvedValue([]),
    sendRoomMessage: jest.fn(),
    sendStageRoomPresence: jest.fn(),
    sendStageRoomPose: jest.fn(),
    subscribeStageRoomState: jest.fn((handler: (state: any) => void) => {
      roomStateHandler = handler;
      return () => undefined;
    }),
    subscribeStageRoomDenied: jest.fn(
      (handler: (event: { roomId?: string; reason?: string }) => void) => {
        deniedHandler = handler;
        return () => undefined;
      },
    ),
    subscribeStageRoomRemoved: jest.fn(
      (handler: (event: { roomId?: string }) => void) => {
        removedHandler = handler;
        return () => undefined;
      },
    ),
    subscribeStageRoomMuted: jest.fn(
      (handler: (event: { roomId?: string; muted: boolean }) => void) => {
        mutedHandler = handler;
        return () => undefined;
      },
    ),
    requestStageRoomInfo: jest.fn((handler: (info: any) => void) =>
      handler({ rooms: [{ roomId: "neon-lab", artists: 2, audience: 0, locked: false }] }),
    ),
    requestStageClock: jest.fn((handler: (sample: { rttMs: number }) => void) =>
      handler({ rttMs: 40 }),
    ),
    setStageRoomMode: jest.fn(),
    setStageRoomLocked: jest.fn(),
    setStageRoomMuted: jest.fn(),
    removeStageRoomArtist: jest.fn(),
    subscribeStageRoomPresence: jest.fn(
      (handler: (event: StageRoomPresence) => void) => {
        presenceHandler = handler;
        return () => undefined;
      },
    ),
    subscribeStageRoomPose: jest.fn(
      (handler: (event: StagePose) => void) => {
        poseHandler = handler;
        return () => undefined;
      },
    ),
    subscribeStagePresenceResult: jest.fn(
      (handler: (delivered: boolean, reason?: string) => void) => {
        presenceResultHandler = handler;
        return () => undefined;
      },
    ),
  };
  let me = { id: "me", artistName: "NOVA" };
  const profile = {
    profile: () => me,
  };
  const avatars = {
    design: signal(DEFAULT_AVATAR_DESIGN),
    serialize: () => DEFAULT_AVATAR_DESIGN,
  };
  const music = { engine: { tempo: () => 128 } };

  let service: StageRoomService;

  const peer = (overrides: Partial<StageRoomPresence> = {}): StageRoomPresence => ({
    artistName: "KAI",
    avatar: { ...DEFAULT_AVATAR_DESIGN, glowColor: "#ff00aa" },
    gesture: "spin",
    mood: "hype",
    hosting: true,
    nowPlaying: "MIDNIGHT DEMO",
    bpm: 140,
    userId: "peer-1",
    ...overrides,
  });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    me = { id: "me", artistName: "NOVA" };
    socketConnected.set(false);
    blockedUsers.set([]);
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        StageRoomService,
        { provide: SocialNetworkingService, useValue: social },
        { provide: UserProfileService, useValue: profile },
        { provide: AvatarDesignService, useValue: avatars },
        { provide: MusicManagerService, useValue: music },
      ],
    });
    service = TestBed.inject(StageRoomService);
  });

  afterEach(() => {
    service.ngOnDestroy();
    jest.useRealTimers();
  });

  it("rejects an unusable room code without joining", () => {
    expect(service.join("!!")).toBe(false);
    expect(service.joined()).toBe(false);
    expect(social.joinRoom).not.toHaveBeenCalled();
  });

  it("joins a room and publishes the artist's avatar identity", () => {
    expect(service.join("Neon Lab")).toBe(true);
    expect(social.joinRoom).toHaveBeenCalledWith("neon-lab");
    expect(social.loadRoomHistory).toHaveBeenCalledWith("neon-lab");
    expect(service.joined()).toBe(true);
    expect(social.sendStageRoomPresence).toHaveBeenCalledWith(
      expect.objectContaining({
        artistName: "NOVA",
        avatar: DEFAULT_AVATAR_DESIGN,
        hosting: false,
        bpm: 128,
      }),
    );
  });

  it("tracks peers from presence and removes them when they leave", () => {
    service.join("neon-lab");

    presenceHandler(peer());
    expect(service.artists()).toHaveLength(1);
    expect(service.artists()[0].design.glowColor).toBe("#ff00aa");
    expect(service.broadcast()?.artistName).toBe("KAI");

    presenceHandler(peer({ left: true, userId: "peer-1" }));
    expect(service.artists()).toEqual([]);
    expect(service.broadcast()).toBeNull();
  });

  it("places a rebuilt row on the peer's last pose instead of the ring spot", () => {
    service.join("neon-lab");
    presenceHandler(peer());
    poseHandler({
      x: 2.4,
      z: -1.1,
      heading: 0.7,
      speed: 0,
      seq: 9,
      userId: "peer-1",
    });

    presenceHandler(peer({ left: true }));
    expect(service.artists()).toEqual([]);

    // The row comes back from presence alone; it already carries the last pose,
    // so the performer is placed there rather than at the default ring spot.
    presenceHandler(peer());
    expect(service.artists()).toHaveLength(1);
    expect(service.artists()[0].pose).toEqual(
      expect.objectContaining({ x: 2.4, z: -1.1, heading: 0.7, seq: 9 }),
    );

    // A peer that never sent a pose still starts from the fallback ring spot.
    presenceHandler(peer({ userId: "peer-2" }));
    expect(service.artists()[1].pose).toBeUndefined();
  });

  it("forgets saved poses when the artist changes rooms", () => {
    service.join("neon-lab");
    presenceHandler(peer());
    poseHandler({
      x: 2.4,
      z: -1.1,
      heading: 0.7,
      speed: 0,
      seq: 9,
      userId: "peer-1",
    });

    service.join("other-room");
    presenceHandler(peer());
    expect(service.artists()[0].pose).toBeUndefined();
  });

  it("remembers a pose that arrives after the peer already left", () => {
    service.join("neon-lab");
    presenceHandler(peer());
    presenceHandler(peer({ left: true }));

    poseHandler({
      x: -1.2,
      z: 0.9,
      heading: -0.2,
      speed: 1.5,
      seq: 12,
      userId: "peer-1",
    });
    presenceHandler(peer());
    expect(service.artists()[0].pose).toEqual(
      expect.objectContaining({ x: -1.2, z: 0.9, seq: 12 }),
    );
  });

  it("ignores its own presence and coerces a hostile packet to a valid look", () => {
    service.join("neon-lab");

    presenceHandler(peer({ userId: "me" }));
    expect(service.artists()).toEqual([]);

    presenceHandler(
      peer({
        userId: "peer-2",
        gesture: "moonwalk" as any,
        mood: "furious" as any,
        avatar: { ...DEFAULT_AVATAR_DESIGN, height: 99, glowColor: "hotpink" },
      }),
    );
    const artist = service.artists()[0];
    expect(artist.gesture).toBe("wave");
    expect(artist.mood).toBe("groove");
    expect(artist.design.height).toBe(1.15);
    expect(artist.design.glowColor).toBe(DEFAULT_AVATAR_DESIGN.glowColor);
  });

  it("refreshes presence on the heartbeat and prunes stale peers", () => {
    service.join("neon-lab");
    presenceHandler(peer());
    expect(service.artists()).toHaveLength(1);

    social.sendStageRoomPresence.mockClear();
    jest.advanceTimersByTime(4_000);
    expect(social.sendStageRoomPresence).toHaveBeenCalledTimes(1);

    // A backgrounded tab's heartbeat is throttled, so a short pause must not
    // erase an artist who is still in the room.
    jest.advanceTimersByTime(12_000);
    expect(service.artists()).toHaveLength(1);

    jest.advanceTimersByTime(90_000);
    expect(service.artists()).toEqual([]);
  });

  it("republishes the standing pose on the heartbeat so a stranded peer returns in place", () => {
    service.join("neon-lab");
    service.setLocalPose({ x: 2.5, z: -1.25, heading: 0.8, speed: 0 }, true);
    social.sendStageRoomPresence.mockClear();
    social.sendStageRoomPose.mockClear();

    // A peer that lost this artist to a stray leave rebuilds the roster row
    // from the next presence packet. The pose must ride along on the same beat
    // or the performer reappears at the default spot until the artist moves.
    jest.advanceTimersByTime(4_000);
    expect(social.sendStageRoomPresence).toHaveBeenCalledTimes(1);
    expect(social.sendStageRoomPose).toHaveBeenCalledWith(
      expect.objectContaining({ x: 2.5, z: -1.25, heading: 0.8 }),
    );

    // And the peer side keeps that position once its identity is back (the
    // server stamps the sender id on the relayed packet).
    presenceHandler(peer());
    poseHandler({ ...social.sendStageRoomPose.mock.calls[0][0], userId: "peer-1" });
    expect(service.artists()[0].pose).toEqual(
      expect.objectContaining({ x: 2.5, z: -1.25 }),
    );
  });

  it("never shows a blank artist name in the roster", () => {
    service.join("neon-lab");

    presenceHandler(peer({ artistName: "   " }));
    expect(service.artists()[0].artistName).toBe("ARTIST");
    presenceHandler(peer({ userId: "peer-2", artistName: "" }));
    expect(service.artists()[1].artistName).toBe("ARTIST");

    me = { id: "me", artistName: " " };
    service.publish();
    expect(social.sendStageRoomPresence).toHaveBeenLastCalledWith(
      expect.objectContaining({ artistName: "ARTIST" }),
    );
  });

  it("rejoins and restores the pose when a stray leave dropped its membership", () => {
    service.join("neon-lab");
    service.setLocalPose({ x: 1.5, z: -2, heading: 0.3, speed: 0 }, true);
    social.joinRoom.mockClear();
    social.sendStageRoomPresence.mockClear();
    social.sendStageRoomPose.mockClear();

    // The server answered that the presence packet never landed because a
    // stray leave erased this artist's room membership. The tab still believes
    // it is in the room, so it has to re-join before republishing.
    presenceResultHandler(false, "not-in-room");

    expect(social.joinRoom).toHaveBeenCalledWith("neon-lab");
    expect(social.sendStageRoomPresence).toHaveBeenCalledTimes(1);
    expect(social.sendStageRoomPose).toHaveBeenCalledWith(
      expect.objectContaining({ x: 1.5, z: -2, heading: expect.closeTo(0.3, 5) }),
    );
  });

  it("retries recovery after the socket reconnects instead of staying latched", () => {
    service.join("neon-lab");
    social.joinRoom.mockClear();

    presenceResultHandler(false, "not-in-room");
    // A second answer before the socket comes back must not storm the server.
    presenceResultHandler(false, "not-in-room");
    expect(social.joinRoom).toHaveBeenCalledTimes(1);

    social.joinRoom.mockClear();
    socketConnected.set(true);
    TestBed.tick();

    // The reconnect effect already re-seated the tab.
    expect(social.joinRoom).toHaveBeenCalled();
    social.joinRoom.mockClear();

    presenceResultHandler(false, "not-in-room");
    expect(social.joinRoom).toHaveBeenCalledTimes(1);
  });

  it("does not re-join for a packet the server only rate limited", () => {
    service.join("neon-lab");
    social.joinRoom.mockClear();
    social.sendStageRoomPresence.mockClear();

    presenceResultHandler(false, "rate-limited");

    expect(social.joinRoom).not.toHaveBeenCalled();
    expect(social.sendStageRoomPresence).not.toHaveBeenCalled();
  });

  it("restores identity and pose when a hidden tab comes back", () => {
    service.join("neon-lab");
    service.setLocalPose({ x: -1.5, z: 2, heading: -0.6, speed: 0 }, true);
    social.sendStageRoomPresence.mockClear();
    social.sendStageRoomPose.mockClear();

    // A throttled tab can miss its beats for long enough that a peer rebuilds
    // the roster row from presence alone; the pose has to come back with it.
    document.dispatchEvent(new Event("visibilitychange"));
    expect(social.sendStageRoomPresence).toHaveBeenCalledTimes(1);
    expect(social.sendStageRoomPose).toHaveBeenCalledWith(
      expect.objectContaining({ x: -1.5, z: 2, heading: -0.6 }),
    );
  });

  it("broadcasts gestures, hosting state and trimmed chat", () => {
    service.join("neon-lab");
    social.sendStageRoomPresence.mockClear();

    service.shareGesture("jump");
    expect(social.sendStageRoomPresence).toHaveBeenLastCalledWith(
      expect.objectContaining({ gesture: "jump", gestureSeq: 1 }),
    );
    service.shareGesture("jump");
    expect(social.sendStageRoomPresence).toHaveBeenLastCalledWith(
      expect.objectContaining({ gesture: "jump", gestureSeq: 2 }),
    );

    service.toggleHosting();
    service.setNowPlayingTitle("NEW JOINT");
    expect(social.sendStageRoomPresence).toHaveBeenLastCalledWith(
      expect.objectContaining({
        hosting: true,
        nowPlaying: "NEW JOINT",
      }),
    );

    service.sendChat("  hello room  ");
    expect(social.sendRoomMessage).toHaveBeenCalledWith("neon-lab", "hello room");
    service.sendChat("   ");
    expect(social.sendRoomMessage).toHaveBeenCalledTimes(1);
  });

  it("publishes a throttled local pose and applies peer positions", () => {
    service.join("neon-lab");
    social.sendStageRoomPose.mockClear();

    service.setLocalPose({ x: 1.5, z: -2, heading: 0.4, speed: 2.2 }, true);
    expect(social.sendStageRoomPose).toHaveBeenLastCalledWith(
      expect.objectContaining({ x: 1.5, z: -2, heading: 0.4, speed: 2.2 }),
    );
    expect(service.getLocalPose().x).toBe(1.5);

    // Walking packets are capped to ~8 Hz.
    jest.advanceTimersByTime(40);
    service.setLocalPose({ x: 1.6, z: -2, heading: 0.4, speed: 2.2 });
    expect(social.sendStageRoomPose).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(100);
    service.setLocalPose({ x: 1.7, z: -2, heading: 0.4, speed: 2.2 });
    expect(social.sendStageRoomPose).toHaveBeenCalledTimes(2);

    presenceHandler(peer());
    poseHandler({
      x: 3,
      z: 0,
      heading: 1,
      speed: 2,
      seq: 10,
      userId: "peer-1",
    });
    expect(service.artists()[0].pose).toEqual(
      expect.objectContaining({ x: 3, z: 0, seq: 10 }),
    );

    // Reordered and malformed packets never move the peer backwards.
    poseHandler({
      x: -3,
      z: 0,
      heading: 0,
      speed: 1,
      seq: 9,
      userId: "peer-1",
    });
    poseHandler({
      x: Number.NaN,
      z: 0,
      heading: 0,
      speed: 1,
      seq: 11,
      userId: "peer-1",
    });
    expect(service.artists()[0].pose).toEqual(
      expect.objectContaining({ x: 3, seq: 10 }),
    );
  });

  it("applies interleaved poses from two sockets of one artist, including a lower sequence", () => {
    service.join("neon-lab");
    presenceHandler(peer());

    const pose = (
      socketId: string,
      seq: number,
      x: number,
    ): StagePose => ({
      x,
      z: 0,
      heading: 0,
      speed: 2,
      seq,
      userId: "peer-1",
      socketId,
    });

    // The fast tab's packet lands first and takes the lead.
    poseHandler(pose("tab-a", 40, 1));
    expect(service.artists()[0].pose).toEqual(
      expect.objectContaining({ x: 1, seq: 40 }),
    );

    // The slower tab of the same artist counts on its own, so its packet can
    // carry a lower sequence — but it may not steal the avatar mid-move, or
    // the performer would flicker between two spots.
    poseHandler(pose("tab-b", 39, 2));
    expect(service.artists()[0].pose).toEqual(
      expect.objectContaining({ x: 1, seq: 40 }),
    );

    // After the handover window the slower tab can take over, and its lower
    // per-socket counter is still news.
    jest.advanceTimersByTime(1_000);
    poseHandler(pose("tab-b", 40, 4));
    expect(service.artists()[0].pose).toEqual(
      expect.objectContaining({ x: 4, seq: 40 }),
    );

    // Reordering within one socket is still dropped.
    poseHandler(pose("tab-b", 38, 5));
    expect(service.artists()[0].pose).toEqual(
      expect.objectContaining({ x: 4, seq: 40 }),
    );
  });

  it("hides a blocked artist's avatar and chat", () => {
    service.join("neon-lab");
    blockedUsers.set([{ userId: "peer-1", artistName: "KAI" }]);

    presenceHandler(peer());
    expect(service.artists()).toEqual([]);

    roomMessages.set([
      {
        roomId: "neon-lab",
        fromUserId: "peer-1",
        fromUserName: "KAI",
        message: "hello",
        timestamp: 1,
      },
      {
        roomId: "neon-lab",
        fromUserId: "peer-2",
        fromUserName: "ACE",
        message: "yo",
        timestamp: 2,
      },
    ]);
    expect(service.visibleMessages().map((message) => message.message)).toEqual([
      "yo",
    ]);
  });

  it("mirrors the room host, lock and mute state and hides muted chat", () => {
    service.join("neon-lab");
    roomStateHandler({
      roomId: "neon-lab",
      hostId: "me",
      locked: true,
      muted: ["me"],
      audience: 1,
    });

    expect(service.isHost()).toBe(true);
    expect(service.locked()).toBe(true);
    expect(service.muted()).toBe(true);
    service.sendChat("hello");
    expect(social.sendRoomMessage).not.toHaveBeenCalled();
    expect(service.status()).toContain("MUTED");

    // The host can act on another artist.
    service.setMuted("peer-1", true);
    expect(social.setStageRoomMuted).toHaveBeenCalledWith(
      "peer-1",
      true,
      expect.any(Function),
    );
    service.setLocked(false);
    expect(social.setStageRoomLocked).toHaveBeenCalled();
    service.removeArtist("peer-1");
    expect(social.removeStageRoomArtist).toHaveBeenCalledWith(
      "peer-1",
      expect.any(Function),
    );
  });

  it("watches as audience without publishing a performer", () => {
    service.join("neon-lab", { audience: true });
    social.sendStageRoomPresence.mockClear();
    social.sendStageRoomPose.mockClear();

    expect(service.audience()).toBe(true);
    expect(social.setStageRoomMode).toHaveBeenCalledWith(true);
    service.publish();
    service.setLocalPose({ x: 1, z: 1, heading: 0, speed: 1 }, true);
    expect(social.sendStageRoomPresence).not.toHaveBeenCalled();
    expect(social.sendStageRoomPose).not.toHaveBeenCalled();

    // Switching back to the floor republishes the identity and pose.
    social.setStageRoomMode.mockImplementation((_mode, ack) => {
      ack?.({ ok: true });
    });
    service.setAudience(false);
    expect(service.audience()).toBe(false);
    expect(social.sendStageRoomPresence).toHaveBeenCalled();
  });

  it("leaves and explains when the room refuses a locked join", () => {
    service.join("neon-lab");
    deniedHandler({ roomId: "neon-lab", reason: "locked" });

    expect(service.joined()).toBe(false);
    expect(service.status()).toContain("LOCKED");
  });

  it("measures ping and counts applied and dropped poses", () => {
    service.join("neon-lab");
    presenceHandler(peer());

    expect(service.stats().rttMs).toBe(40);
    expect(service.beat().synced).toBe(true);

    poseHandler({
      x: 1,
      z: 0,
      heading: 0,
      speed: 2,
      seq: 10,
      userId: "peer-1",
      socketId: "tab-a",
    });
    poseHandler({
      x: 2,
      z: 0,
      heading: 0,
      speed: 2,
      seq: 9,
      userId: "peer-1",
      socketId: "tab-a",
    });

    expect(service.stats().received).toBe(2);
    expect(service.stats().applied).toBe(1);
    expect(service.stats().dropped).toBe(1);
  });

  it("remembers the last room so a reload can rejoin it", () => {
    service.join("neon-lab");
    expect(service.recentRooms()).toContain("neon-lab");
    expect(service.inviteLink()).toContain("room=neon-lab");

    // A reload cannot call leave, so the stored room survives it (leave(false)
    // stands in for the reload). An explicit leave clears it.
    service.leave(false);
    expect(service.resumeLastRoom()).toBe(true);
    expect(service.roomId()).toBe("neon-lab");
    expect(social.joinRoom).toHaveBeenLastCalledWith("neon-lab");

    service.leave();
    expect(service.resumeLastRoom()).toBe(false);
  });

  it("clamps a local pose to the playable disc before publishing", () => {
    service.join("neon-lab");
    social.sendStageRoomPose.mockClear();
    service.setLocalPose({ x: 40, z: 0, heading: 9, speed: 99 }, true);
    const sent = social.sendStageRoomPose.mock.calls[0][0];
    expect(Math.hypot(sent.x, sent.z)).toBeCloseTo(4.4);
    expect(sent.speed).toBe(4.5);
    expect(Math.abs(sent.heading)).toBeLessThanOrEqual(Math.PI);
  });

  it("leaves the room and clears the stage", () => {
    service.join("neon-lab");
    presenceHandler(peer());
    service.leave();

    expect(social.leaveRoom).toHaveBeenCalled();
    expect(service.joined()).toBe(false);
    expect(service.roomId()).toBe("");
    expect(service.artists()).toEqual([]);
  });
});
