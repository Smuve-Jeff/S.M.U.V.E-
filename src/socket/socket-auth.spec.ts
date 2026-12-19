import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { io as ioClient } from "socket.io-client";
import jwt from "jsonwebtoken";
import {
  createChallenge,
  filterBlocked,
  isEitherBlocked,
  listRoomMessages,
  persistRoomMessage,
} from "@/services";
import {
  endLiveStream,
  findStreamByToken,
  getCurrentLiveStream,
  resolveViewerJoin,
  redeemViewerJoin,
  startLiveStream,
} from "@/services/live-stream.service";
import {
  announceFriendWentLive,
  emitFriendRequestReceived,
  provisionChallengeLobby,
  setFriendLiveEndNotifier,
  setFriendLiveNotifier,
  setupSocketIO,
} from "./index";
import liveStreamRoutes from "@/routes/live-stream.routes";
import socialRoutes from "@/routes/social.routes";

// The socket server only touches the database inside handlers (presence sync,
// studio collab) — never during the connection/auth handshake — so a stub
// data-source is enough to exercise the real handshake flow.
jest.mock("@/database/data-source", () => {
  const chain = {
    select: jest.fn(() => chain),
    from: jest.fn(() => chain),
    innerJoin: jest.fn(() => chain),
    leftJoin: jest.fn(() => chain),
    where: jest.fn(() => chain),
    andWhere: jest.fn(() => chain),
    orderBy: jest.fn(() => chain),
    limit: jest.fn(() => chain),
    take: jest.fn(() => chain),
    update: jest.fn(() => chain),
    set: jest.fn(() => chain),
    delete: jest.fn(() => chain),
    insert: jest.fn(() => chain),
    into: jest.fn(() => chain),
    values: jest.fn(() => chain),
    orUpdate: jest.fn(() => chain),
    execute: jest.fn(async () => ({ affected: 1 })),
    getRawMany: jest.fn(async () => []),
    getMany: jest.fn(async () => []),
  };
  return {
    AppDataSource: {
      createQueryBuilder: jest.fn(() => chain),
      // The handshake re-reads the account to enforce session revocation, so
      // the stub has to answer that one lookup with a live account.
      getRepository: jest.fn(() => ({
        findOne: jest.fn(async () => ({
          id: 1,
          role: "user",
          tokenVersion: 0,
        })),
      })),
    },
  };
});

jest.mock("@/services", () => ({
  createChallenge: jest.fn(
    async (fromUserId: string, fromUserName: string, input: any) => ({
      id: 1,
      fromUserId,
      fromUserName,
      toUserId: input.toUserId,
      gameId: input.gameId,
      gameName: input.gameName || "GAME",
      message: input.message || null,
      status: "pending",
      timestamp: Date.now(),
      isNew: true,
    }),
  ),
  createStudioSession: jest.fn(async () => ({ id: "sess_1" })),
  upsertSessionMember: jest.fn(async () => undefined),
  hasStudioPermission: jest.fn(async () => true),
  persistMessage: jest.fn(async () => ({})),
  persistNotification: jest.fn(async () => ({})),
  activateSessionMember: jest.fn(async () => undefined),
  buildSessionSyncPayload: jest.fn(async () => ({})),
  markStudioSessionInviteNotificationsRead: jest.fn(async () => ({
    success: true,
    updated: 0,
  })),
  isEitherBlocked: jest.fn(async () => false),
  filterBlocked: jest.fn(async (_userId: string, users: any[]) => users),
  assertOwnershipOrAdmin: jest.fn((actor: any, routeUserId: string) => {
    if (actor.role !== "admin" && String(actor.userId) !== routeUserId) {
      throw Object.assign(new Error("Access denied"), { statusCode: 403 });
    }
  }),
  blockUser: jest.fn(async (_userId: string, blockedUserId: string) => ({
    success: true,
    blockedUserId,
  })),
  clearFriendRequestNotifications: jest.fn(async () => ({ success: true })),
  isUserBlocked: jest.fn(async () => false),
  listRoomMessages: jest.fn(async () => []),
  persistRoomMessage: jest.fn(async (input: any) => ({
    id: 1,
    roomId: input.roomId,
    userId: input.userId,
    userName: input.userName || input.userId,
    message: input.message,
    timestamp: Date.now(),
  })),
  invalidateBlockCache: jest.fn(() => undefined),
}));

jest.mock("@/services/studio-collab.service", () => ({
  getStudioMember: jest.fn(async () => ({ status: "active" })),
}));

// In-memory stand-in for the durable room store. A fresh setupSocketIO call
// reads the same map, which is exactly what a server restart looks like.
jest.mock("@/services/stage-room-settings.service", () => {
  const store = new Map<string, unknown>();
  return {
    __store: store,
    STAGE_ROOM_SETTINGS_MAX_AGE_MS: 86_400_000,
    loadStageRoomSettings: jest.fn(async (roomId: string) =>
      store.get(roomId) ?? null,
    ),
    saveStageRoomSettings: jest.fn(async (settings: any) => {
      store.set(settings.roomId, {
        ...settings,
        muted: [...settings.muted],
      });
    }),
  };
});

jest.mock("@/services/live-stream.service", () => ({
  LIVE_STREAM_PLATFORMS: ["smuve", "twitch", "kick", "facebook", "youtube"],
  LIVE_GO_LIVE_PLATFORMS: ["smuve", "twitch", "kick", "facebook"],
  listActiveLiveStreams: jest.fn(async () => []),
  startLiveStream: jest.fn(async (input: any) => ({
    id: 1,
    shareToken: "tok_test",
    hostId: input.hostId,
    hostDisplayName: input.hostDisplayName ?? null,
    platform: input.platform,
    gameId: input.gameId ?? null,
    lobbyId: input.lobbyId ?? null,
    payload: input.payload ?? null,
    active: true,
    startedAt: new Date().toISOString(),
    endedAt: null,
    viewerJoins: 0,
    shareUrl: `https://smuvejeffpresents.com/tha-spot?game=${input.gameId ?? ""}&live=tok_test`,
  })),
  getCurrentLiveStream: jest.fn(async () => null),
  endLiveStream: jest.fn(async () => ({ success: true, streamId: null })),
  resolveViewerJoin: jest.fn(async (token: string) => ({
    id: 1,
    shareToken: token,
    hostId: "h",
    hostDisplayName: null,
    platform: "twitch",
    gameId: "g",
    lobbyId: null,
    payload: {},
    active: true,
    startedAt: new Date().toISOString(),
    endedAt: null,
    viewerJoins: 0,
    shareUrl: "https://smuvejeffpresents.com/tha-spot",
  })),
  liveViewerKey: (
    userId: string | number | null | undefined,
    viewerId: unknown,
  ) => {
    const account = userId == null ? "" : String(userId);
    if (account && !account.startsWith("guest:")) return `user:${account}`;
    const guest =
      typeof viewerId === "string"
        ? viewerId.trim().replace(/^guest:/, "")
        : "";
    return guest ? `guest:${guest}` : null;
  },
  redeemViewerJoin: jest.fn(
    async (token: string, _viewerKey?: string | null) => ({
      id: 1,
      shareToken: token,
      hostId: "h",
      hostDisplayName: null,
      platform: "twitch",
      gameId: "g",
      lobbyId: null,
      payload: {},
      active: true,
      startedAt: new Date().toISOString(),
      endedAt: null,
      viewerJoins: 1,
      shareUrl: "https://smuvejeffpresents.com/tha-spot",
    }),
  ),
  findStreamByToken: jest.fn(async () => null),
}));

jest.mock("@/services/game-invite.service", () => ({
  issueInvite: jest.fn(async (input: any) => ({
    id: 1,
    token: "tok_test",
    gameId: input.gameId,
    mode: input.mode,
    createdById: input.createdById,
    targetUserId: input.targetUserId ?? null,
    payload: input.payload ?? null,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    consumedAt: null,
    consumedById: null,
    revoked: false,
    shareUrl: `https://smuvejeffpresents.com/tha-spot?game=${input.gameId}&mode=${input.mode}&invite=tok_test`,
  })),
  consumeInvite: jest.fn(async (token: string, userId: string | null) => ({
    id: 1,
    token,
    gameId: "g",
    mode: "online",
    createdById: "host",
    targetUserId: null,
    payload: {},
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    consumedAt: new Date().toISOString(),
    consumedById: userId,
    revoked: false,
    shareUrl: "https://smuvejeffpresents.com/tha-spot",
    wasRestricted: false,
    alreadyConsumed: false,
  })),
  resolveInvite: jest.fn(async (token: string) => ({
    id: 1,
    token,
    gameId: "g",
    mode: "online",
    createdById: "host",
    targetUserId: null,
    payload: {},
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    consumedAt: null,
    consumedById: null,
    revoked: false,
    shareUrl: "https://smuvejeffpresents.com/tha-spot",
  })),
}));

jest.setTimeout(15000);

describe("socket.io handshake + JWT auth", () => {
  let httpServer: ReturnType<typeof createServer>;
  let port: number;
  const clients: ReturnType<typeof ioClient>[] = [];

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api", liveStreamRoutes);
    app.use("/api/users", socialRoutes);
    httpServer = createServer(app);
    setupSocketIO(httpServer);
    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    port = (httpServer.address() as AddressInfo).port;
  });

  afterAll(async () => {
    clients.forEach((client) => client.close());
    clients.length = 0;
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  const url = () => `http://localhost:${port}`;
  const mk = (id: number) => {
    const client = ioClient(url(), {
      auth: {
        token: jwt.sign({ userId: id, role: "user" }, process.env.JWT_SECRET!),
      },
      transports: ["websocket", "polling"],
    });
    clients.push(client);
    return client;
  };
  const connect = (client: ReturnType<typeof mk>) =>
    new Promise<void>((resolve, reject) => {
      client.once("connect", () => resolve());
      client.once("connect_error", (error) => reject(error));
    });

  it("delivers a friend-request event only to the recipient", async () => {
    const recipient = mk(801);
    const bystander = mk(802);
    await Promise.all([connect(recipient), connect(bystander)]);

    const received = new Promise<any>((resolve) => {
      recipient.once("friend_request_received", resolve);
    });
    const leaked = jest.fn();
    bystander.on("friend_request_received", leaked);

    emitFriendRequestReceived({ toUserId: "801", fromUserId: "999" });

    await expect(received).resolves.toEqual({ fromUserId: "999" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(leaked).not.toHaveBeenCalled();
  });

  it("accepts a client that presents a valid JWT", (done) => {
    const token = jwt.sign(
      { userId: 42, role: "user" },
      process.env.JWT_SECRET!,
    );
    const client = ioClient(url(), {
      auth: { token },
      transports: ["websocket", "polling"],
    });
    const timer = setTimeout(() => {
      client.close();
      done(new Error("connect timeout — valid token was rejected"));
    }, 5000);

    client.on("connect", () => {
      clearTimeout(timer);
      client.close();
      done();
    });
    client.on("connect_error", (err) => {
      clearTimeout(timer);
      client.close();
      done(new Error(`connect_error: ${err.message}`));
    });
  });

  it("rejects a client that presents no token", (done) => {
    const client = ioClient(url(), {
      auth: {},
      transports: ["websocket", "polling"],
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      client.close();
      done(new Error("socket was not rejected without a token"));
    }, 5000);
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.close();
      done(err);
    };

    client.on("connect", () =>
      finish(new Error("unexpectedly connected without a token")),
    );
    client.on("connect_error", () => finish());
    client.on("disconnect", () => finish());
  });

  it("rejects a client that presents a garbage token", (done) => {
    const client = ioClient(url(), {
      auth: { token: "garbage.token.here" },
      transports: ["websocket", "polling"],
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      client.close();
      done(new Error("socket was not rejected with a garbage token"));
    }, 5000);
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.close();
      done(err);
    };

    client.on("connect", () =>
      finish(new Error("unexpectedly connected with a garbage token")),
    );
    client.on("connect_error", () => finish());
    client.on("disconnect", () => finish());
  });

  it("delivers persisted room history on join_room", (done) => {
    const token = jwt.sign(
      { userId: 90, role: "user" },
      process.env.JWT_SECRET!,
    );
    const client = ioClient(url(), {
      auth: { token },
      transports: ["websocket", "polling"],
    });
    const timer = setTimeout(() => {
      client.close();
      done(new Error("room_history timeout"));
    }, 5000);
    jest.mocked(listRoomMessages).mockResolvedValueOnce([
      {
        id: 5,
        roomId: "lobby-x",
        userId: "u2",
        userName: "Rival",
        message: "gg",
        timestamp: 1234,
      },
    ]);
    client.on("connect", () => {
      client.emit("join_room", "lobby-x");
    });
    client.on("room_history", (data: any) => {
      clearTimeout(timer);
      client.close();
      expect(data.roomId).toBe("lobby-x");
      expect(data.messages[0].message).toBe("gg");
      expect(jest.mocked(listRoomMessages)).toHaveBeenCalledWith("lobby-x", 50);
      done();
    });
    client.on("connect_error", (err) => {
      clearTimeout(timer);
      client.close();
      done(new Error(`connect_error: ${err.message}`));
    });
  });

  it("persists + broadcasts room messages with the server row id", (done) => {
    const token = jwt.sign(
      { userId: 91, role: "user" },
      process.env.JWT_SECRET!,
    );
    const clientA = ioClient(url(), {
      auth: { token },
      transports: ["websocket", "polling"],
    });
    const clientB = ioClient(url(), {
      auth: { token },
      transports: ["websocket", "polling"],
    });
    const timer = setTimeout(() => {
      clientA.close();
      clientB.close();
      done(new Error("room message timeout"));
    }, 5000);
    let aJoined = false;
    let bJoined = false;
    const maybeSend = () => {
      if (!aJoined || !bJoined) return;
      // Both clients are confirmed in the room (history is emitted AFTER the
      // server joins the socket to the room) — safe to send.
      jest.mocked(persistRoomMessage).mockResolvedValueOnce({
        id: 42,
        roomId: "lobby-y",
        userId: "91",
        userName: "91",
        message: "yo lobby",
        timestamp: 5678,
      });
      clientA.emit("send_room_message", {
        roomId: "lobby-y",
        message: "yo lobby",
      });
    };
    clientA.on("connect", () => clientA.emit("join_room", "lobby-y"));
    clientB.on("connect", () => clientB.emit("join_room", "lobby-y"));
    clientA.on("room_history", () => {
      aJoined = true;
      maybeSend();
    });
    clientB.on("room_history", () => {
      bJoined = true;
      maybeSend();
    });
    clientB.on("room_message", (data: any) => {
      clearTimeout(timer);
      clientA.close();
      clientB.close();
      expect(jest.mocked(persistRoomMessage)).toHaveBeenCalledWith(
        expect.objectContaining({
          roomId: "lobby-y",
          message: "yo lobby",
          userId: "91",
        }),
      );
      expect(data.id).toBe(42);
      expect(data.message).toBe("yo lobby");
      done();
    });
  });

  it("relays stage presence to the room and bounds a hostile avatar", async () => {
    const a = mk(940);
    const b = mk(941);
    await Promise.all([connect(a), connect(b)]);

    const joinRoom = (client: ReturnType<typeof mk>, roomId: string) =>
      new Promise<void>((resolve) => {
        client.once("room_history", () => resolve());
        client.emit("join_room", roomId);
      });
    await Promise.all([joinRoom(a, "stage-lab"), joinRoom(b, "stage-lab")]);

    const received = new Promise<any>((resolve) =>
      b.once("stage_room_presence", resolve),
    );
    const selfEcho = jest.fn();
    a.on("stage_room_presence", selfEcho);

    a.emit("stage_room_presence", {
      artistName: "  KAI  ",
      avatar: {
        name: "KAI ICE",
        suitColor: "#ABCDEF",
        glowColor: "hotpink",
        height: 99,
        build: 0.1,
        aura: 4,
        accessory: "jetpack",
      },
      gesture: "moonwalk",
      mood: "fury",
      hosting: true,
      nowPlaying: "MIDNIGHT DEMO",
      bpm: 999,
      // An older client may still send this; the relay no longer claims audio.
      listening: true,
    });

    const data = await received;
    expect(data.userId).toBe("940");
    expect(data.artistName).toBe("KAI");
    expect(data.avatar.suitColor).toBe("#abcdef");
    expect(data.avatar.glowColor).toBe("#2ba09c");
    expect(data.avatar.height).toBe(1.15);
    expect(data.avatar.build).toBe(0.85);
    expect(data.avatar.aura).toBe(1);
    expect(data.avatar.accessory).toBe("antenna");
    expect(data.gesture).toBe("wave");
    expect(data.mood).toBe("groove");
    expect(data.hosting).toBe(true);
    expect(data.nowPlaying).toBe("MIDNIGHT DEMO");
    expect(data.bpm).toBe(300);
    expect(data.listening).toBeUndefined();

    // Stage presence is for the rest of the room, never an echo to the sender.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(selfEcho).not.toHaveBeenCalled();
  });

  it("replays stage presence to a late joiner and announces a stage leave", async () => {
    const a = mk(942);
    const b = mk(943);
    await Promise.all([connect(a), connect(b)]);

    const joinRoom = (client: ReturnType<typeof mk>, roomId: string) =>
      new Promise<void>((resolve) => {
        client.once("room_history", () => resolve());
        client.emit("join_room", roomId);
      });
    await joinRoom(a, "stage-late");
    a.emit("stage_room_presence", {
      artistName: "NOVA",
      avatar: { name: "NOVA PRIME", glowColor: "#8b5cf6" },
      gesture: "spin",
      mood: "hype",
      hosting: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 250));

    const replay = new Promise<any>((resolve) =>
      b.once("stage_room_presence", resolve),
    );
    await joinRoom(b, "stage-late");
    const presence = await replay;
    expect(presence.userId).toBe("942");
    expect(presence.artistName).toBe("NOVA");
    expect(presence.avatar.name).toBe("NOVA PRIME");
    expect(presence.gesture).toBe("spin");

    const left = new Promise<any>((resolve) =>
      b.once("stage_room_presence", resolve),
    );
    a.emit("stage_room_leave");
    await expect(left).resolves.toEqual({ userId: "942", left: true });
  });

  it("acks stage presence and reports a lost room membership", async () => {
    const artist = mk(946);
    await connect(artist);

    const joinStage = new Promise<void>((resolve) => {
      artist.once("room_history", () => resolve());
      artist.emit("join_room", "stage-ack");
    });
    await joinStage;

    const sendPresence = () =>
      new Promise<any>((resolve) => {
        artist.emit(
          "stage_room_presence",
          {
            artistName: "NOVA",
            avatar: { name: "NOVA PRIME" },
            gesture: "spin",
            mood: "hype",
            hosting: false,
          },
          resolve,
        );
      });

    await expect(sendPresence()).resolves.toEqual({ deliverable: true });

    // A stray leave clears membership while the client still believes it is in
    // the room. This ack is what lets the stage re-join instead of silently
    // heartbeating into a void and being erased from every peer roster.
    artist.emit("stage_room_leave");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(sendPresence()).resolves.toEqual({
      deliverable: false,
      reason: "not-in-room",
    });
  });

  it("keeps an artist on stage when one of their two tabs leaves", async () => {
    // Two sockets, one artist: the same JWT subject signs both tabs in.
    const tabA = mk(970);
    const tabB = mk(970);
    const peer = mk(971);
    await Promise.all([connect(tabA), connect(tabB), connect(peer)]);

    const joinRoom = (client: ReturnType<typeof mk>, roomId: string) =>
      new Promise<void>((resolve) => {
        client.once("room_history", () => resolve());
        client.emit("join_room", roomId);
      });
    await joinRoom(peer, "stage-two-tabs");
    await joinRoom(tabA, "stage-two-tabs");
    await joinRoom(tabB, "stage-two-tabs");

    const seen = new Promise<any>((resolve) =>
      peer.once("stage_room_presence", resolve),
    );
    tabA.emit("stage_room_presence", {
      artistName: "NOVA",
      avatar: { name: "NOVA PRIME" },
      gesture: "spin",
      mood: "hype",
      hosting: false,
    });
    await expect(seen).resolves.toEqual(
      expect.objectContaining({ userId: "970", artistName: "NOVA" }),
    );

    // One tab leaving must not clear the shared artist row or announce a leave.
    const leftCue = jest.fn();
    peer.on("stage_room_presence", leftCue);
    tabA.emit("stage_room_leave");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(leftCue).not.toHaveBeenCalled();

    // The other tab still holds a seat: its presence is deliverable.
    const stillOnStage = new Promise<any>((resolve) =>
      peer.once("stage_room_presence", resolve),
    );
    const ack = new Promise<any>((resolve) =>
      tabB.emit(
        "stage_room_presence",
        {
          artistName: "NOVA II",
          avatar: { name: "NOVA PRIME" },
          gesture: "spin",
          mood: "hype",
          hosting: false,
        },
        resolve,
      ),
    );
    await expect(ack).resolves.toEqual({ deliverable: true });
    await expect(stillOnStage).resolves.toEqual(
      expect.objectContaining({ userId: "970", artistName: "NOVA II" }),
    );

    // Only the last tab out announces the leave.
    const left = new Promise<any>((resolve) =>
      peer.once("stage_room_presence", resolve),
    );
    tabB.emit("stage_room_leave");
    await expect(left).resolves.toEqual({ userId: "970", left: true });
  });

  it("lets both tabs of one artist move in the same room", async () => {
    // Two sockets, one artist, one room. Their sequence counters are
    // independent, so a per-user guard would drop the lower tab's packets.
    const tabA = mk(980);
    const tabB = mk(980);
    const peer = mk(981);
    await Promise.all([connect(tabA), connect(tabB), connect(peer)]);

    const joinRoom = (client: ReturnType<typeof mk>, roomId: string) =>
      new Promise<void>((resolve) => {
        client.once("room_history", () => resolve());
        client.emit("join_room", roomId);
      });
    await joinRoom(peer, "stage-two-tab-poses");
    await joinRoom(tabA, "stage-two-tab-poses");
    await joinRoom(tabB, "stage-two-tab-poses");

    const received: any[] = [];
    peer.on("stage_room_pose", (pose: any) => received.push(pose));
    const move = (client: ReturnType<typeof mk>, x: number, seq: number) =>
      client.emit("stage_room_pose", { x, z: 0, heading: 0, speed: 1, seq });

    // Interleave equal sequences from each tab: both must reach the room.
    move(tabA, 1, 1);
    move(tabB, -1, 1);
    move(tabA, 2, 2);
    move(tabB, -2, 2);
    await new Promise((resolve) => setTimeout(resolve, 300));

    // Arrival order across two sockets is not guaranteed, so compare as a set.
    expect(received.map((pose) => pose.x).sort((a, b) => a - b)).toEqual([
      -2, -1, 1, 2,
    ]);
    expect(received.every((pose) => pose.userId === "980")).toBe(true);

    // Ordering still holds inside one tab.
    received.length = 0;
    move(tabA, 3, 2);
    move(tabA, 4, 3);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received.map((pose) => pose.x)).toEqual([4]);
  });

  it("stamps the sending socket id on each relayed stage pose", async () => {
    const tabA = mk(982);
    const tabB = mk(982);
    const peer = mk(983);
    await Promise.all([connect(tabA), connect(tabB), connect(peer)]);

    const joinRoom = (client: ReturnType<typeof mk>, roomId: string) =>
      new Promise<void>((resolve) => {
        client.once("room_history", () => resolve());
        client.emit("join_room", roomId);
      });
    await joinRoom(peer, "stage-pose-socket-id");
    await joinRoom(tabA, "stage-pose-socket-id");
    await joinRoom(tabB, "stage-pose-socket-id");

    const received: any[] = [];
    peer.on("stage_room_pose", (pose: any) => received.push(pose));
    tabA.emit("stage_room_pose", { x: 1, z: 0, heading: 0, speed: 1, seq: 1 });
    tabB.emit("stage_room_pose", { x: 2, z: 0, heading: 0, speed: 1, seq: 1 });
    await new Promise((resolve) => setTimeout(resolve, 300));

    // The observer needs the socket id to order packets per tab, not per
    // artist, because both tabs count their own sequences.
    expect(tabA.id).toEqual(expect.any(String));
    expect(tabB.id).toEqual(expect.any(String));
    expect(received).toHaveLength(2);
    expect(received.every((pose) => pose.userId === "982")).toBe(true);
    expect(received.map((pose) => pose.socketId).sort()).toEqual(
      [tabA.id, tabB.id].sort(),
    );
    expect(received.find((pose) => pose.x === 1)?.socketId).toBe(tabA.id);
    expect(received.find((pose) => pose.x === 2)?.socketId).toBe(tabB.id);
  });

  it("clamps, orders and replays stage poses for the room", async () => {
    const a = mk(944);
    const b = mk(945);
    await Promise.all([connect(a), connect(b)]);
    const joinRoom = (client: ReturnType<typeof mk>, roomId: string) =>
      new Promise<void>((resolve) => {
        client.once("room_history", () => resolve());
        client.emit("join_room", roomId);
      });
    await joinRoom(a, "stage-pose");
    await joinRoom(b, "stage-pose");

    const first = new Promise<any>((resolve) =>
      b.once("stage_room_pose", resolve),
    );
    a.emit("stage_room_pose", {
      x: 100,
      z: -100,
      heading: 9,
      speed: 99,
      seq: 10,
      gesture: "moonwalk",
      gestureSeq: 2,
    });
    const pose = await first;
    expect(pose.userId).toBe("944");
    expect(Math.hypot(pose.x, pose.z)).toBeCloseTo(4.4);
    expect(pose.speed).toBe(4.5);
    expect(pose.heading).toBeCloseTo(Math.atan2(Math.sin(9), Math.cos(9)));
    expect(pose.gesture).toBeUndefined();
    expect(pose.gestureSeq).toBe(2);

    // Equal and older sequences are reordered packets, not new movement.
    const received = jest.fn();
    b.on("stage_room_pose", received);
    a.emit("stage_room_pose", {
      x: -1,
      z: 0,
      heading: 0,
      speed: 1,
      seq: 10,
    });
    a.emit("stage_room_pose", {
      x: -2,
      z: 0,
      heading: 0,
      speed: 1,
      seq: 9,
    });
    // A string coordinate is not a number and must be rejected outright.
    a.emit("stage_room_pose", {
      x: "5",
      z: 0,
      heading: 0,
      speed: 1,
      seq: 12,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received).not.toHaveBeenCalled();

    const fresh = new Promise<any>((resolve) =>
      b.once("stage_room_pose", resolve),
    );
    a.emit("stage_room_pose", {
      x: 1,
      z: 2,
      heading: 0.5,
      speed: 2,
      seq: 11,
    });
    await expect(fresh).resolves.toEqual(
      expect.objectContaining({ userId: "944", x: 1, z: 2, seq: 11 }),
    );

    // A late joiner receives the stored position after the identity replay.
    const c = mk(946);
    await connect(c);
    const replay = new Promise<any>((resolve) =>
      c.once("stage_room_pose", resolve),
    );
    await joinRoom(c, "stage-pose");
    await expect(replay).resolves.toEqual(
      expect.objectContaining({ userId: "944", x: 1, z: 2, seq: 11 }),
    );

    // Leaving removes the stored pose, so the next joiner sees no ghost.
    const left = new Promise<any>((resolve) =>
      b.once("stage_room_presence", resolve),
    );
    a.emit("stage_room_leave");
    await expect(left).resolves.toEqual({ userId: "944", left: true });
    const d = mk(947);
    await connect(d);
    const ghost = jest.fn();
    d.on("stage_room_pose", ghost);
    await joinRoom(d, "stage-pose");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(ghost).not.toHaveBeenCalled();
  });

  it("broadcasts the authoritative lobby_list when a party is created", (done) => {
    const tokenA = jwt.sign(
      { userId: 101, role: "user" },
      process.env.JWT_SECRET!,
    );
    const tokenB = jwt.sign(
      { userId: 102, role: "user" },
      process.env.JWT_SECRET!,
    );
    const clientA = ioClient(url(), {
      auth: { token: tokenA },
      transports: ["websocket", "polling"],
    });
    const clientB = ioClient(url(), {
      auth: { token: tokenB },
      transports: ["websocket", "polling"],
    });
    const timer = setTimeout(() => {
      clientA.close();
      clientB.close();
      done(new Error("lobby_list timeout"));
    }, 5000);
    clientB.on("lobby_list", (lobbies: any[]) => {
      if (!Array.isArray(lobbies) || lobbies.length === 0) return; // initial empty directory
      clearTimeout(timer);
      clientA.close();
      clientB.close();
      const lobby = lobbies.find((l) => l.partyId === "party-abc");
      expect(lobby).toBeDefined();
      expect(lobby.gameId).toBe("pacman");
      expect(lobby.memberCount).toBe(1);
      expect(lobby.leaderId).toBe("101");
      done();
    });
    clientA.on("connect", () => {
      clientA.emit("create_party", { partyId: "party-abc", gameId: "pacman" });
    });
  });

  it("drops DM delivery when either party is blocked", (done) => {
    const tokenA = jwt.sign(
      { userId: 111, role: "user" },
      process.env.JWT_SECRET!,
    );
    const tokenB = jwt.sign(
      { userId: 112, role: "user" },
      process.env.JWT_SECRET!,
    );
    const clientA = ioClient(url(), {
      auth: { token: tokenA },
      transports: ["websocket", "polling"],
    });
    const clientB = ioClient(url(), {
      auth: { token: tokenB },
      transports: ["websocket", "polling"],
    });
    const timer = setTimeout(() => {
      clientA.close();
      clientB.close();
      done(new Error("blocked DM was not dropped"));
    }, 5000);
    let aConnected = false;
    let bConnected = false;
    const maybeSend = () => {
      if (!aConnected || !bConnected) return;
      jest.mocked(isEitherBlocked).mockResolvedValueOnce(true);
      clientA.emit("send_message", { toUserId: "112", message: "hi" });
      // Give the (blocked) handler time to resolve, then assert no delivery
      // and no persistence.
      setTimeout(() => {
        clearTimeout(timer);
        clientA.close();
        clientB.close();
        const { persistMessage } = jest.requireMock("@/services") as {
          persistMessage: jest.Mock;
        };
        expect(persistMessage).not.toHaveBeenCalled();
        done();
      }, 800);
    };
    clientA.on("connect", () => {
      aConnected = true;
      maybeSend();
    });
    clientB.on("connect", () => {
      bConnected = true;
      maybeSend();
    });
    clientB.on("private_message", () => {
      clearTimeout(timer);
      clientA.close();
      clientB.close();
      done(new Error("blocked DM reached the recipient"));
    });
  });

  it("rejects a full lobby with party_join_failed", (done) => {
    const mk = (id: number) =>
      ioClient(url(), {
        auth: {
          token: jwt.sign(
            { userId: id, role: "user" },
            process.env.JWT_SECRET!,
          ),
        },
        transports: ["websocket", "polling"],
      });
    const clients = [mk(201), mk(202), mk(203), mk(204), mk(205)];
    const failures: { partyId: string; reason: string }[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      clients.forEach((c) => c.close());
      done(new Error("full-lobby rejection never arrived"));
    }, 8000);
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clients.forEach((c) => c.close());
      done(err);
    };
    clients.forEach((c) => {
      c.on("party_join_failed", (data: { partyId: string; reason: string }) => {
        failures.push(data);
        // Exactly one joiner must be rejected, with the full reason.
        setTimeout(() => {
          if (failures.length === 1 && failures[0].reason === "lobby_full") {
            finish();
          } else {
            finish(
              new Error(
                `expected exactly one lobby_full rejection, got ${JSON.stringify(failures)}`,
              ),
            );
          }
        }, 800);
      });
    });
    let connected = 0;
    clients.forEach((c, _idx) => {
      c.on("connect", () => {
        connected++;
        if (connected === clients.length) {
          // Create first, THEN join — so no joiner can hit lobby_not_found.
          clients[0].emit("create_party", {
            partyId: "party-full",
            gameId: "pacman",
          });
          setTimeout(() => {
            for (let i = 1; i < clients.length; i++) {
              clients[i].emit("join_party", { partyId: "party-full" });
            }
          }, 300);
        }
      });
    });
  });

  it("removes a user from their previous lobby when they join a new one", (done) => {
    const tokenA = jwt.sign(
      { userId: 211, role: "user" },
      process.env.JWT_SECRET!,
    );
    const tokenB = jwt.sign(
      { userId: 212, role: "user" },
      process.env.JWT_SECRET!,
    );
    const clientA = ioClient(url(), {
      auth: { token: tokenA },
      transports: ["websocket", "polling"],
    });
    const clientB = ioClient(url(), {
      auth: { token: tokenB },
      transports: ["websocket", "polling"],
    });
    let aReady = false;
    let bReady = false;
    const timer = setTimeout(() => {
      clientA.close();
      clientB.close();
      done(new Error("lobby switch test timed out"));
    }, 8000);
    const maybeStart = () => {
      if (!aReady || !bReady) return;
      // Strict sequencing: create → join → (B confirmed in room) → switch.
      clientA.emit("create_party", { partyId: "party-old", gameId: "pacman" });
      setTimeout(() => {
        clientB.emit("join_party", { partyId: "party-old" });
      }, 300);
    };
    clientA.on("connect", () => {
      aReady = true;
      maybeStart();
    });
    clientB.on("connect", () => {
      bReady = true;
      maybeStart();
    });
    // B hears its own join broadcast — proof it is inside party-old.
    clientB.on("user_joined_party", (data: { userId: string }) => {
      if (data.userId !== "212") return;
      // Switching lobbies must eject B from party-old first.
      clientB.emit("create_party", {
        partyId: "party-second",
        gameId: "pacman",
      });
    });
    clientA.on("user_left_party", (data: { userId: string }) => {
      if (data.userId !== "212") return;
      clearTimeout(timer);
      clientA.close();
      clientB.close();
      done();
    });
  });

  it("keeps third-party devices out of a split-screen pair", (done) => {
    const mk = (id: number) =>
      ioClient(url(), {
        auth: {
          token: jwt.sign(
            { userId: id, role: "user" },
            process.env.JWT_SECRET!,
          ),
        },
        transports: ["websocket", "polling"],
      });
    const host = mk(221);
    const guest = mk(222);
    const third = mk(223);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      // Drop the fail-safe timer so it cannot outlive the test and keep the
      // Jest worker alive until it fires.
      clearTimeout(timer);
      host.close();
      guest.close();
      third.close();
      done(err);
    };
    timer = setTimeout(
      () => finish(new Error("split-screen pair-capacity test timed out")),
      8000,
    );
    // Fully sequential: host registers → guest registers → pair ready →
    // third device tries to steal the guest slot → rejected → legit
    // host→guest snapshot still flows while the impostor path stays dead.
    host.on("connect", () => {
      setTimeout(() => {
        host.emit("split_screen_register", {
          lobbyId: "split-cap",
          role: "host",
        });
      }, 100);
    });
    host.on("split_screen_role_assigned", () => {
      setTimeout(() => {
        guest.emit("split_screen_register", {
          lobbyId: "split-cap",
          role: "guest",
        });
      }, 100);
    });
    guest.on("split_screen_ready", () => {
      setTimeout(() => {
        third.emit("split_screen_register", {
          lobbyId: "split-cap",
          role: "guest",
        });
        third.emit("split_screen_sync", {
          lobbyId: "split-cap",
          snapshot: { score: 999, ts: Date.now() },
        });
      }, 100);
    });
    third.on("split_screen_pair_full", () => {
      // Third device rejected — the legit host→guest path must still work.
      host.emit("split_screen_sync", {
        lobbyId: "split-cap",
        snapshot: { score: 10, ts: Date.now() },
      });
    });
    guest.on(
      "split_screen_snapshot",
      (data: { fromUserId: string; snapshot: { score?: number } }) => {
        if (data.fromUserId === "223") {
          finish(new Error("impostor snapshot reached the guest"));
          return;
        }
        if (data.fromUserId === "221" && data.snapshot.score === 10) {
          setTimeout(() => finish(), 400);
        }
      },
    );
  });

  it("bootstraps a late-joining split-screen guest with the cached peer snapshot", (done) => {
    const tokenHost = jwt.sign(
      { userId: 221, role: "user" },
      process.env.JWT_SECRET!,
    );
    const tokenGuest = jwt.sign(
      { userId: 222, role: "user" },
      process.env.JWT_SECRET!,
    );
    const host = ioClient(url(), {
      auth: { token: tokenHost },
      transports: ["websocket"],
    });
    const guest = ioClient(url(), {
      auth: { token: tokenGuest },
      transports: ["websocket"],
    });
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      // Drop the fail-safe timer so it cannot outlive the test and keep the
      // Jest worker alive until it fires.
      clearTimeout(timer);
      host.close();
      guest.close();
      done(err);
    };
    timer = setTimeout(
      () =>
        finish(new Error("split-screen late-join bootstrap test timed out")),
      8000,
    );
    host.on("connect", () => {
      setTimeout(() => {
        host.emit("split_screen_register", {
          lobbyId: "split-latejoin",
          role: "host",
        });
      }, 100);
    });
    host.on("split_screen_role_assigned", () => {
      // Host plays solo BEFORE any guest exists: the server must cache this
      // frame and replay it to the guest as soon as they register.
      host.emit("split_screen_sync", {
        lobbyId: "split-latejoin",
        snapshot: { level: "LV_03", score: 42, turn: "host", ts: Date.now() },
      });
      setTimeout(() => {
        guest.emit("split_screen_register", {
          lobbyId: "split-latejoin",
          role: "guest",
        });
      }, 250);
    });
    guest.on(
      "split_screen_snapshot",
      (data: {
        fromUserId: string;
        lobbyId: string;
        snapshot: { score?: number; level?: string };
      }) => {
        try {
          expect(data.lobbyId).toBe("split-latejoin");
          expect(data.fromUserId).toBe("221");
          expect(data.snapshot.score).toBe(42);
          expect(data.snapshot.level).toBe("LV_03");
          finish();
        } catch (e) {
          finish(e as Error);
        }
      },
    );
  });

  it("rate-limits typing so bursts are dropped", (done) => {
    const tokenA = jwt.sign(
      { userId: 121, role: "user" },
      process.env.JWT_SECRET!,
    );
    const tokenB = jwt.sign(
      { userId: 122, role: "user" },
      process.env.JWT_SECRET!,
    );
    // Websocket-only: events sent in one synchronous burst are processed
    // back-to-back, so the sliding window is deterministic.
    const clientA = ioClient(url(), {
      auth: { token: tokenA },
      transports: ["websocket"],
    });
    const clientB = ioClient(url(), {
      auth: { token: tokenB },
      transports: ["websocket"],
    });
    const received: string[] = [];
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clientA.close();
      clientB.close();
      done(err);
    };
    const timer = setTimeout(
      () => finish(new Error("typing rate-limit test timed out")),
      7000,
    );
    let aConnected = false;
    let bConnected = false;
    const maybeBurst = () => {
      if (!aConnected || !bConnected) return;
      for (let i = 0; i < 4; i++) {
        clientA.emit("typing", { toUserId: "122", isTyping: true });
      }
    };
    clientA.on("connect", () => {
      aConnected = true;
      maybeBurst();
    });
    clientB.on("connect", () => {
      bConnected = true;
      maybeBurst();
    });
    clientB.on("user_typing", (data: any) => {
      received.push(String(data.isTyping));
      // Budget is 3/1s; after the burst (plus generous slack for delivery),
      // exactly 3 must have arrived — the 4th is dropped server-side.
      if (received.length >= 3) {
        setTimeout(() => {
          clearTimeout(timer);
          if (received.length !== 3) {
            finish(
              new Error(
                `rate limit failed — expected 3 deliveries, got ${received.length}`,
              ),
            );
            return;
          }
          // After the window passes, a fresh event is delivered again.
          setTimeout(() => {
            clientA.emit("typing", { toUserId: "122", isTyping: false });
            setTimeout(() => {
              finish(
                received.length === 4
                  ? undefined
                  : new Error("rate limit did not reset after window"),
              );
            }, 500);
          }, 1100);
        }, 1500);
      }
    });
  });

  it("persists challenge messages and returns a sender acknowledgement", (done) => {
    const sender = mk(401);
    const recipient = mk(402);
    const deliveries: any[] = [];
    const confirmations: any[] = [];
    recipient.on("incoming_challenge", (record: any) =>
      deliveries.push(record),
    );
    sender.on("challenge_persisted", (record: any) =>
      confirmations.push(record),
    );
    Promise.all([connect(sender), connect(recipient)])
      .then(() => {
        sender.emit("register_presence", {
          userId: "401",
          metadata: { artistName: "PLAYER" },
        });
        recipient.emit("register_presence", {
          userId: "402",
          metadata: { artistName: "RIVAL" },
        });
        setTimeout(
          () =>
            sender.emit(
              "challenge_player",
              {
                toUserId: "402",
                gameId: "pacman",
                message: "GG",
                gameName: "PAC-MAN",
              },
              (ack: any) => {
                try {
                  expect(ack.ok).toBe(true);
                  expect(deliveries).toHaveLength(1);
                  expect(deliveries[0]).toMatchObject({
                    fromUserId: "401",
                    toUserId: "402",
                    gameId: "pacman",
                    message: "GG",
                  });
                  expect(confirmations).toHaveLength(1);
                  expect(createChallenge).toHaveBeenCalledWith(
                    "401",
                    expect.any(String),
                    expect.objectContaining({
                      toUserId: "402",
                      gameId: "pacman",
                      message: "GG",
                    }),
                  );
                  done();
                } catch (err) {
                  done(err);
                }
              },
            ),
          100,
        );
      })
      .catch(done);
  });

  it("rejects self-challenges through the socket acknowledgement", (done) => {
    const sender = mk(403);
    sender.on("connect", () =>
      sender.emit(
        "challenge_player",
        {
          toUserId: "403",
          gameId: "pacman",
        },
        (ack: any) => {
          try {
            expect(ack).toMatchObject({
              ok: false,
              error: "You cannot challenge yourself",
            });
            done();
          } catch (err) {
            done(err);
          }
        },
      ),
    );
  });

  it("retires live alerts whose broadcast is over on presence sync", async () => {
    const { AppDataSource } = jest.requireMock("@/database/data-source");
    AppDataSource.createQueryBuilder.mockClear();
    const token = jwt.sign(
      { userId: 7, role: "user" },
      process.env.JWT_SECRET!,
    );
    const client = ioClient(url(), {
      auth: { token },
      transports: ["websocket", "polling"],
    });
    await new Promise<void>((resolve) => client.on("connect", () => resolve()));

    client.emit("register_presence", { userId: "7", metadata: {} });
    await new Promise((resolve) => setTimeout(resolve, 300));

    const chains = AppDataSource.createQueryBuilder.mock.results.map(
      (result: { value: any }) => result.value,
    );
    const updates = chains.filter((chain: any) =>
      chain.set.mock.calls.some(
        ([values]: [{ isRead?: boolean }]) => values?.isRead === true,
      ),
    );
    expect(updates.length).toBeGreaterThan(0);
    const where = updates
      .flatMap((chain: any) => chain.where.mock.calls)
      .map(([sql]: [string]) => sql)
      .join(" ");
    expect(where).toContain("friend_live");
    expect(where).toContain("live_streams");
    client.close();
  });

  it("keeps a user present while any of their sockets is still connected", (done) => {
    // Social + matchmaking clients each hold their own socket for the same
    // user. Losing one must not delete presence while the other is alive.
    const token = jwt.sign(
      { userId: 7, role: "user" },
      process.env.JWT_SECRET!,
    );
    const opts = { auth: { token }, transports: ["websocket", "polling"] };
    const clientA = ioClient(url(), opts);
    const clientB = ioClient(url(), opts);
    let aReady = false;
    let bReady = false;

    const startPresence = () => {
      if (!aReady || !bReady) return;
      clientA.emit("register_presence", {
        userId: "7",
        metadata: { artistName: "SOCKET_A" },
      });
      clientB.emit("register_presence", {
        userId: "7",
        metadata: { artistName: "SOCKET_B" },
      });
      // Let the broadcasts land, then drop socket A.
      setTimeout(() => {
        clientA.close();
        let sawStaleOffline = false;
        const onUsers = (users: unknown[]) => {
          if (
            Array.isArray(users) &&
            !users.some((u) => (u as { userId?: unknown }).userId === "7")
          ) {
            sawStaleOffline = true;
          }
        };
        clientB.on("users_online", onUsers);
        // If presence was wrongly deleted on A's disconnect, the server
        // broadcasts users_online WITHOUT user 7 within this window.
        setTimeout(() => {
          clientB.off("users_online", onUsers);
          clientB.close();
          done(
            sawStaleOffline
              ? new Error(
                  "presence was dropped while another socket for the user remained connected",
                )
              : undefined,
          );
        }, 1000);
      }, 300);
    };

    const failFast = (label: string) => {
      done(
        new Error(
          `${label} failed to connect — cannot verify presence retention`,
        ),
      );
    };

    clientA.on("connect", () => {
      aReady = true;
      startPresence();
    });
    clientA.on("connect_error", () => failFast("client A"));
    clientB.on("connect", () => {
      bReady = true;
      startPresence();
    });
    clientB.on("connect_error", () => failFast("client B"));
  });

  it("notifies other users when a host starts and ends a live stream", async () => {
    const host = mk(501);
    const peer = mk(502);
    await Promise.all([connect(host), connect(peer)]);

    const waitForDirectory = (reason: "started" | "ended") =>
      new Promise<{ reason: string }>((resolve, reject) => {
        const timer = setTimeout(() => {
          peer.off("live_directory_changed", handler);
          reject(new Error(`no live_directory_changed(${reason}) event`));
        }, 5000);
        const handler = (data: { reason?: string }) => {
          if (data?.reason !== reason) return;
          clearTimeout(timer);
          peer.off("live_directory_changed", handler);
          resolve(data as { reason: string });
        };
        peer.on("live_directory_changed", handler);
      });

    const startedP = waitForDirectory("started");
    host.emit("live_stream_start", {
      platform: "smuve",
      gameId: "halo",
    });
    const started = await startedP;
    expect(started.reason).toBe("started");
    expect(jest.mocked(startLiveStream)).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "501",
        platform: "smuve",
        gameId: "halo",
      }),
    );

    const endedP = waitForDirectory("ended");
    host.emit("live_stream_end", {});
    const ended = await endedP;
    expect(ended.reason).toBe("ended");
    expect(jest.mocked(endLiveStream)).toHaveBeenCalledWith("501", false);
  });

  it("sends each connected user a differently filtered presence roster", async () => {
    const clientA = mk(301);
    const clientB = mk(302);
    await Promise.all([connect(clientA), connect(clientB)]);
    clientA.emit("register_presence", {
      userId: "301",
      metadata: { artistName: "A" },
    });
    clientB.emit("register_presence", {
      userId: "302",
      metadata: { artistName: "B" },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    jest.mocked(filterBlocked).mockImplementation(async (recipientId, users) =>
      String(recipientId) === "301"
        ? users.filter((u) => String(u.userId) !== "302")
        : users,
    );

    const waitForRoster = (
      client: ReturnType<typeof mk>,
      predicate: (users: any[]) => boolean,
      label: string,
    ) =>
      new Promise<any[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          client.off("users_online", handler);
          reject(new Error(`no filtered users_online payload: ${label}`));
        }, 5000);
        const handler = (users: any[]) => {
          if (!Array.isArray(users) || !predicate(users)) return;
          clearTimeout(timer);
          client.off("users_online", handler);
          resolve(users);
        };
        client.on("users_online", handler);
      });

    const rosterA = waitForRoster(
      clientA,
      (users) => users.every((u) => u.userId !== "302"),
      "A hides B",
    );
    const rosterB = waitForRoster(
      clientB,
      (users) => users.some((u) => u.userId === "301"),
      "B sees A",
    );

    clientB.emit("update_status", { metadata: { artistName: "B2" } });

    const [usersA, usersB] = await Promise.all([rosterA, rosterB]);
    expect(usersA.map((u) => u.userId)).not.toContain("302");
    expect(usersB.map((u) => u.userId)).toContain("301");

    jest
      .mocked(filterBlocked)
      .mockImplementation(async (_userId, users) => users);
  });

  it("updates both rosters after a REST block without a status change", async () => {
    const clientA = mk(401);
    const clientB = mk(402);
    await Promise.all([connect(clientA), connect(clientB)]);
    clientA.emit("register_presence", {
      userId: "401",
      metadata: { artistName: "A" },
    });
    clientB.emit("register_presence", {
      userId: "402",
      metadata: { artistName: "B" },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Only the REST block flips this gate, so a registration broadcast cannot
    // satisfy the assertions before the route runs.
    let blocked = false;
    jest.mocked(filterBlocked).mockImplementation(async (recipientId, users) => {
      if (!blocked) return users;
      const other = String(recipientId) === "401" ? "402" : "401";
      return users.filter((u) => String(u.userId) !== other);
    });

    const waitForRoster = (
      client: ReturnType<typeof mk>,
      predicate: (users: any[]) => boolean,
      label: string,
    ) =>
      new Promise<any[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          client.off("users_online", handler);
          reject(new Error(`no post-block roster: ${label}`));
        }, 5000);
        const handler = (users: any[]) => {
          if (!Array.isArray(users) || !predicate(users)) return;
          clearTimeout(timer);
          client.off("users_online", handler);
          resolve(users);
        };
        client.on("users_online", handler);
      });

    const rosterA = waitForRoster(
      clientA,
      (users) => users.every((u) => u.userId !== "402"),
      "blocker hides the blocked user",
    );
    const rosterB = waitForRoster(
      clientB,
      (users) => users.every((u) => u.userId !== "401"),
      "blocked user hides the blocker",
    );
    blocked = true;

    const token = jwt.sign(
      { userId: 401, role: "user" },
      process.env.JWT_SECRET!,
    );
    const response = await fetch(`${url()}/api/users/401/blocks/402`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);

    const [usersA, usersB] = await Promise.all([rosterA, rosterB]);
    expect(usersA.map((u) => u.userId)).not.toContain("402");
    expect(usersA.map((u) => u.userId)).toContain("401");
    expect(usersB.map((u) => u.userId)).not.toContain("401");
    expect(usersB.map((u) => u.userId)).toContain("402");

    jest
      .mocked(filterBlocked)
      .mockImplementation(async (_userId, users) => users);
  });

  it("broadcasts live identity in users_online after a Go Live update_status", async () => {
    const host = mk(701);
    const peer = mk(702);
    await Promise.all([connect(host), connect(peer)]);

    const waitForPresence = (
      predicate: (user: any) => boolean,
      label: string,
    ) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => {
          peer.off("users_online", handler);
          reject(new Error(`no users_online payload: ${label}`));
        }, 5000);
        const handler = (users: any[]) => {
          if (!Array.isArray(users)) return;
          const found = users.find(
            (u) => String(u.userId) === "701" && predicate(u),
          );
          if (!found) return;
          clearTimeout(timer);
          peer.off("users_online", handler);
          resolve(found);
        };
        peer.on("users_online", handler);
      });

    const liveP = waitForPresence(
      (u) => u.live === true && u.liveShareToken === "tok_presence",
      "live metadata",
    );
    host.emit("register_presence", {
      userId: "701",
      metadata: { artistName: "HOST" },
    });
    host.emit("update_status", {
      metadata: {
        live: true,
        livePlatform: "smuve",
        liveShareToken: "tok_presence",
        liveGameId: "halo",
      },
    });
    const live = await liveP;
    expect(live).toMatchObject({
      artistName: "HOST",
      live: true,
      livePlatform: "smuve",
      liveShareToken: "tok_presence",
      liveGameId: "halo",
    });

    // A second socket for the same user (the matchmaking client) must MERGE
    // its presence metadata, not wipe the live identity the host published.
    const survivorP = waitForPresence(
      (u) =>
        u.live === true &&
        u.liveShareToken === "tok_presence" &&
        u.status === "online",
      "live metadata after a second socket loads",
    );
    const matchmaking = mk(701);
    await connect(matchmaking);
    matchmaking.emit("register_presence", {
      userId: "701",
      metadata: { artistName: "HOST", status: "online" },
    });
    const survivor = await survivorP;
    expect(survivor.live).toBe(true);

    const endedP = waitForPresence((u) => u.live === false, "live false");
    host.emit("update_status", { metadata: { live: false } });
    const ended = await endedP;
    expect(ended.live).toBe(false);
  });

  it("broadcasts live_directory_changed for REST-driven start and end", async () => {
    const hostToken = jwt.sign(
      { userId: 601, role: "user", tv: 0 },
      process.env.JWT_SECRET!,
    );
    const host = ioClient(url(), {
      auth: { token: hostToken },
      transports: ["websocket", "polling"],
    });
    clients.push(host);
    const peer = mk(602);
    await Promise.all([connect(host), connect(peer)]);

    const waitForDirectory = (reason: "started" | "ended") =>
      new Promise<{ reason: string }>((resolve, reject) => {
        const timer = setTimeout(() => {
          peer.off("live_directory_changed", handler);
          reject(new Error(`no live_directory_changed(${reason}) event`));
        }, 5000);
        const handler = (data: { reason?: string }) => {
          if (data?.reason !== reason) return;
          clearTimeout(timer);
          peer.off("live_directory_changed", handler);
          resolve(data as { reason: string });
        };
        peer.on("live_directory_changed", handler);
      });

    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${hostToken}`,
    };

    const startedP = waitForDirectory("started");
    const startRes = await fetch(`${url()}/api/users/601/live-streams`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        platform: "smuve",
        gameId: "halo",
        hostDisplayName: "HOST",
      }),
    });
    if (startRes.status !== 201) {
      throw new Error(
        `start failed: ${startRes.status} ${await startRes.text()}`,
      );
    }
    const started = await startedP;
    expect(started.reason).toBe("started");
    expect(jest.mocked(startLiveStream)).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "601",
        platform: "smuve",
        gameId: "halo",
      }),
    );

    const endedP = waitForDirectory("ended");
    const endRes = await fetch(`${url()}/api/users/601/live-streams/end`, {
      method: "POST",
      headers,
      body: "{}",
    });
    if (endRes.status !== 200) {
      throw new Error(`end failed: ${endRes.status} ${await endRes.text()}`);
    }
    const ended = await endedP;
    expect(ended.reason).toBe("ended");
    expect(jest.mocked(endLiveStream)).toHaveBeenCalledWith("601", false);
  });

  it("ends the host live stream when their last socket disconnects", (done) => {
    const token = jwt.sign(
      { userId: 777, role: "user" },
      process.env.JWT_SECRET!,
    );
    const client = ioClient(url(), {
      auth: { token },
      transports: ["websocket", "polling"],
    });
    // The row must survive the drop and close when the grace expires.
    process.env.LIVE_HOST_DROP_GRACE_MS = "200";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    let poll: ReturnType<typeof setInterval> | undefined = undefined;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      delete process.env.LIVE_HOST_DROP_GRACE_MS;
      clearTimeout(timer);
      clearInterval(poll);
      client.close();
      done(err);
    };
    timer = setTimeout(
      () =>
        finish(
          new Error("disconnect never triggered endLiveStream for a live host"),
        ),
      5000,
    );
    // Filter by unique host id so earlier tests on the shared mock do not count.
    poll = setInterval(() => {
      const calls = jest
        .mocked(endLiveStream)
        .mock.calls.filter(([hostId]) => hostId === "777");
      if (calls.length > 0) finish();
    }, 100);
    client.on("connect", () => {
      client.emit("live_stream_start", { platform: "twitch" });
      // Let the server mark presence live, then hard-drop the only socket.
      setTimeout(() => client.close(), 300);
    });
    client.on("connect_error", () => finish(new Error("connect_error")));
  });


  it("keys the public redeem on the shared viewer id, not the request IP", async () => {
    (redeemViewerJoin as jest.Mock).mockClear();
    const response = await fetch(
      `${url()}/api/live-streams/join/tok_live/redeem`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ viewerId: "guest:shared-guest" }),
      },
    );

    expect(response.status).toBe(200);
    expect(redeemViewerJoin).toHaveBeenCalledWith(
      "tok_live",
      "guest:shared-guest",
    );
  });

  // ── Live room settings: host lock, mute, remove, audience, clock, voice ──
  const joinStage = (client: ReturnType<typeof mk>, roomId: string) =>
    new Promise<void>((resolve) => {
      client.once("room_history", () => resolve());
      client.emit("join_room", roomId);
    });
  const onceFrom = <T,>(client: ReturnType<typeof mk>, event: string) =>
    new Promise<T>((resolve) => client.once(event, resolve));
  const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));
  const emitAck = <T,>(
    client: ReturnType<typeof mk>,
    event: string,
    payload: unknown,
  ) =>
    new Promise<T>((resolve) => {
      client.emit(event, payload, resolve);
    });

  it("lets the host lock a room and refuses other artists until unlock", async () => {
    const host = mk(1001);
    const guest = mk(1002);
    await Promise.all([connect(host), connect(guest)]);
    await joinStage(host, "stage-locked");

    const stateP = onceFrom<any>(host, "stage_room_state");
    await expect(
      emitAck(host, "stage_room_lock", { locked: true }),
    ).resolves.toEqual({ ok: true });
    expect((await stateP).locked).toBe(true);

    const deniedP = onceFrom<any>(guest, "stage_room_denied");
    const history = jest.fn();
    guest.on("room_history", history);
    guest.emit("join_room", "stage-locked");
    await expect(deniedP).resolves.toEqual({
      roomId: "stage-locked",
      reason: "locked",
    });
    await settle(150);
    expect(history).not.toHaveBeenCalled();

    // The host can still re-join their own locked room.
    const hostAgain = mk(1001);
    await connect(hostAgain);
    const stateAgain = onceFrom<any>(hostAgain, "stage_room_state");
    await joinStage(hostAgain, "stage-locked");
    expect((await stateAgain).hostId).toBe("1001");

    await emitAck(host, "stage_room_lock", { locked: false });
    await joinStage(guest, "stage-locked");
    expect(guest.connected).toBe(true);
  });

  it("keeps a muted artist's chat out of the room", async () => {
    const host = mk(1003);
    const guest = mk(1004);
    await Promise.all([connect(host), connect(guest)]);
    await joinStage(host, "stage-mute");
    await joinStage(guest, "stage-mute");

    const muteNotice = onceFrom<any>(guest, "stage_room_muted");
    await expect(
      emitAck(host, "stage_room_mute", { userId: "1004", muted: true }),
    ).resolves.toEqual({ ok: true });
    await expect(muteNotice).resolves.toEqual({
      roomId: "stage-mute",
      muted: true,
    });

    const heard = jest.fn();
    host.on("room_message", heard);
    guest.emit("send_room_message", {
      roomId: "stage-mute",
      message: "can anyone hear me",
    });
    await settle(300);
    expect(heard).not.toHaveBeenCalled();

    await emitAck(host, "stage_room_mute", { userId: "1004", muted: false });
    // Drop any one-shot mock row left in the queue by an earlier test.
    jest.mocked(persistRoomMessage).mockReset();
    jest.mocked(persistRoomMessage).mockImplementation(async (input: any) => ({
      id: 77,
      roomId: input.roomId,
      userId: input.userId,
      userName: input.userName ?? input.userId,
      message: input.message,
      timestamp: Date.now(),
    }));
    const delivered = onceFrom<any>(host, "room_message");
    guest.emit("send_room_message", {
      roomId: "stage-mute",
      message: "back again",
    });
    await expect(delivered).resolves.toEqual(
      expect.objectContaining({ message: "back again" }),
    );
  });

  it("removes an artist on host command and stops their relays", async () => {
    const host = mk(1005);
    const guest = mk(1006);
    await Promise.all([connect(host), connect(guest)]);
    await joinStage(host, "stage-remove");
    await joinStage(guest, "stage-remove");

    const removedP = onceFrom<any>(guest, "stage_room_removed");
    await expect(
      emitAck(host, "stage_room_remove", { userId: "1006" }),
    ).resolves.toEqual({ ok: true });
    await expect(removedP).resolves.toEqual({ roomId: "stage-remove" });

    const hostPose = jest.fn();
    host.on("stage_room_pose", hostPose);
    guest.emit("stage_room_pose", {
      x: 1,
      z: 0,
      heading: 0,
      speed: 1,
      seq: 1,
    });
    await settle(200);
    expect(hostPose).not.toHaveBeenCalled();
  });

  it("keeps an audience tab off the floor while it still watches", async () => {
    const performer = mk(1007);
    const viewer = mk(1008);
    await Promise.all([connect(performer), connect(viewer)]);
    await joinStage(performer, "stage-audience");
    await joinStage(viewer, "stage-audience");

    await expect(
      emitAck(viewer, "stage_room_mode", { audience: true }),
    ).resolves.toEqual({ ok: true, audience: true });

    const fromViewer = jest.fn();
    performer.on("stage_room_pose", fromViewer);
    viewer.emit("stage_room_pose", {
      x: 2,
      z: 0,
      heading: 0,
      speed: 1,
      seq: 1,
    });
    await settle(200);
    expect(fromViewer).not.toHaveBeenCalled();

    const seenP = onceFrom<any>(viewer, "stage_room_pose");
    performer.emit("stage_room_pose", {
      x: -2,
      z: 0,
      heading: 0,
      speed: 1,
      seq: 5,
    });
    await expect(seenP).resolves.toEqual(
      expect.objectContaining({ userId: "1007", x: -2 }),
    );
  });

  it("lists live rooms and reports the sender's own room settings", async () => {
    const host = mk(1009);
    await connect(host);
    await joinStage(host, "stage-directory");

    const info = await emitAck<any>(host, "stage_room_info", {});
    expect(info.room).toEqual(
      expect.objectContaining({
        roomId: "stage-directory",
        hostId: "1009",
        locked: false,
      }),
    );
    const listed = info.rooms.find(
      (room: any) => room.roomId === "stage-directory",
    );
    expect(listed).toEqual(
      expect.objectContaining({ artists: 1, locked: false }),
    );
  });

  it("answers a room clock sample with the server time", async () => {
    const client = mk(1010);
    await connect(client);
    const sample = await emitAck<any>(client, "stage_room_clock", {
      t0: 123456,
    });
    expect(sample.t0).toBe(123456);
    expect(sample.t1).toEqual(expect.any(Number));
    expect(Math.abs(Date.now() - sample.t1)).toBeLessThan(5_000);
  });

  it("relays voice signaling only between opted-in sockets", async () => {
    const a = mk(1011);
    const b = mk(1012);
    const outsider = mk(1013);
    await Promise.all([connect(a), connect(b), connect(outsider)]);
    await joinStage(a, "stage-voice");
    await joinStage(b, "stage-voice");
    await joinStage(outsider, "stage-voice");

    const aJoined = await emitAck<any>(a, "stage_voice_join", {});
    expect(aJoined).toEqual({ ok: true, socketId: a.id, peers: [] });

    const joinedNotice = onceFrom<any>(a, "stage_voice_peer_joined");
    const bJoined = await emitAck<any>(b, "stage_voice_join", {});
    expect(bJoined.peers).toEqual([a.id]);
    await expect(joinedNotice).resolves.toEqual({
      socketId: b.id,
      userId: "1012",
    });

    const leaked = jest.fn();
    outsider.on("stage_voice_signal", leaked);
    const signalP = onceFrom<any>(b, "stage_voice_signal");
    a.emit("stage_voice_signal", {
      toSocketId: b.id,
      signal: { description: { type: "offer", sdp: "v=0 test" } },
    });
    const signal = await signalP;
    expect(signal.fromSocketId).toBe(a.id);
    expect(signal.signal.description.type).toBe("offer");

    // A non-voice socket cannot target a voice peer and gets nothing.
    a.emit("stage_voice_signal", {
      toSocketId: outsider.id,
      signal: { description: { type: "offer", sdp: "v=0 leak" } },
    });
    await settle(150);
    expect(leaked).not.toHaveBeenCalled();
  });

  it("gives two tabs of one artist separate pose budgets", async () => {
    const tabA = mk(1014);
    const tabB = mk(1014);
    const peer = mk(1015);
    await Promise.all([connect(tabA), connect(tabB), connect(peer)]);
    await joinStage(peer, "stage-two-budgets");
    await joinStage(tabA, "stage-two-budgets");
    await joinStage(tabB, "stage-two-budgets");

    const received: any[] = [];
    peer.on("stage_room_pose", (pose: any) => received.push(pose));
    // A shared per-user allowance is 120 packets; 90 each must all land.
    for (let seq = 1; seq <= 90; seq += 1) {
      tabA.emit("stage_room_pose", { x: 1, z: 0, heading: 0, speed: 1, seq });
      tabB.emit("stage_room_pose", { x: -1, z: 0, heading: 0, speed: 1, seq });
    }
    await settle(800);
    expect(received).toHaveLength(180);
  });

  it("sends room settings to a joiner", async () => {
    const host = mk(1016);
    await connect(host);
    const stateP = onceFrom<any>(host, "stage_room_state");
    host.emit("join_room", "stage-state-on-join");
    await expect(stateP).resolves.toEqual(
      expect.objectContaining({
        roomId: "stage-state-on-join",
        hostId: "1016",
        locked: false,
        audience: 0,
      }),
    );
  });

  it("restores the host, lock and mute list after a server restart", async () => {
    const settingsStore = (
      jest.requireMock("@/services/stage-room-settings.service") as any
    ).__store as Map<string, any>;
    settingsStore.clear();
    const roomId = "stage-persist";

    const host = mk(1101);
    const guest = mk(1102);
    await Promise.all([connect(host), connect(guest)]);
    await joinStage(host, roomId);
    await joinStage(guest, roomId);
    await emitAck(host, "stage_room_lock", { locked: true });
    await emitAck(host, "stage_room_mute", { userId: "1102", muted: true });
    await settle(200);
    expect(settingsStore.get(roomId)).toEqual(
      expect.objectContaining({
        hostId: "1101",
        locked: true,
        muted: ["1102"],
      }),
    );

    // Restart: a new socket server, no in-memory settings, same store.
    const restarted = createServer();
    setupSocketIO(restarted);
    await new Promise<void>((resolve) => restarted.listen(0, resolve));
    const newPort = (restarted.address() as AddressInfo).port;
    const reconnect = (id: number) =>
      ioClient(`http://localhost:${newPort}`, {
        auth: {
          token: jwt.sign({ userId: id, role: "user" }, process.env.JWT_SECRET!),
        },
        transports: ["websocket", "polling"],
      });
    const waitConnect = (client: ReturnType<typeof reconnect>) =>
      new Promise<void>((resolve, reject) => {
        client.once("connect", () => resolve());
        client.once("connect_error", reject);
      });

    const newHost = reconnect(1101);
    const newcomer = reconnect(1103);
    const returningGuest = reconnect(1102);
    try {
      await Promise.all([
        waitConnect(newHost),
        waitConnect(newcomer),
        waitConnect(returningGuest),
      ]);

      // The lock outlived the restart: a new artist is still refused.
      const denied = onceFrom<any>(newcomer, "stage_room_denied");
      newcomer.emit("join_room", roomId);
      await expect(denied).resolves.toEqual({ roomId, reason: "locked" });

      // The saved host comes back as host even though they are not first in.
      const stateP = onceFrom<any>(newHost, "stage_room_state");
      newHost.emit("join_room", roomId);
      const state = await stateP;
      expect(state).toEqual(
        expect.objectContaining({ hostId: "1101", locked: true }),
      );
      expect(state.muted).toEqual(["1102"]);

      // The saved mute still silences that artist after the restart.
      await emitAck(newHost, "stage_room_lock", { locked: false });
      await joinStage(returningGuest, roomId);
      const heard = jest.fn();
      newHost.on("room_message", heard);
      returningGuest.emit("send_room_message", {
        roomId,
        message: "still muted",
      });
      await settle(250);
      expect(heard).not.toHaveBeenCalled();
    } finally {
      [newHost, newcomer, returningGuest].forEach((client) => client.close());
      await new Promise<void>((resolve) => restarted.close(() => resolve()));
    }
  });
});

describe("resolved-match lobby provisioning + in-match relays", () => {
  let httpServer: ReturnType<typeof createServer>;
  let port: number;
  const clients: ReturnType<typeof mkServer>[] = [];

  beforeAll(async () => {
    httpServer = createServer();
    setupSocketIO(httpServer);
    await new Promise<void>((resolve) => httpServer.listen(0, resolve));
    port = (httpServer.address() as AddressInfo).port;
  });

  afterEach(() => {
    // A failed assertion must not leak open sockets into the afterAll close.
    clients.forEach((c) => c.close());
    clients.length = 0;
  });

  afterAll(async () => {
    clients.forEach((c) => c.close());
    clients.length = 0;
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  const url = () => `http://localhost:${port}`;
  const mkServer = (id: number) =>
    ioClient(url(), {
      auth: {
        token: jwt.sign(
          { userId: id, role: "user" },
          process["env"].JWT_SECRET!,
        ),
      },
      transports: ["websocket", "polling"],
    });
  const mk = (id: number) => {
    const c = mkServer(id);
    clients.push(c);
    return c;
  };

  const connect = (client: ReturnType<typeof mkServer>) =>
    new Promise<void>((resolve, reject) => {
      client.on("connect", () => resolve());
      client.on("connect_error", () =>
        reject(new Error("test client failed to connect")),
      );
    });

  const waitFor = (fn: () => boolean, ms = 7000) =>
    new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const iv = setInterval(() => {
        if (fn()) {
          clearInterval(iv);
          resolve();
        } else if (Date.now() - start > ms) {
          clearInterval(iv);
          reject(new Error("waitFor timed out"));
        }
      }, 40);
    });

  it("provisions ONE shared lobby for an accepted challenge that both players join", async () => {
    const challenger = mk(301);
    const opponent = mk(302);
    const lobbyList: any[] = [];
    const readyEvents: any[] = [];
    const joins: string[] = [];
    challenger.on("lobby_list", (l: any) => {
      if (Array.isArray(l)) lobbyList.push(...l);
    });
    opponent.on("lobby_list", (l: any) => {
      if (Array.isArray(l)) lobbyList.push(...l);
    });
    const onReady = (d: any) => readyEvents.push(d);
    challenger.on("challenge_lobby_ready", onReady);
    opponent.on("challenge_lobby_ready", onReady);
    challenger.on("user_joined_party", (d: any) => joins.push(d.userId));
    opponent.on("user_joined_party", (d: any) => joins.push(d.userId));

    await Promise.all([connect(challenger), connect(opponent)]);

    // Simulate the REST accept path: accept provisions the room, and a
    // concurrent duplicate accept must converge on the SAME room.
    const partyId1 = provisionChallengeLobby({
      id: 777,
      fromUserId: "301",
      toUserId: "302",
      gameId: "tekken-3-elite",
    });
    const partyId2 = provisionChallengeLobby({
      id: 777,
      fromUserId: "301",
      toUserId: "302",
      gameId: "tekken-3-elite",
    });
    expect(partyId1).toBeTruthy();
    expect(partyId2).toBe(partyId1);

    await waitFor(() => readyEvents.length >= 2);
    expect(readyEvents.every((r) => r.partyId === partyId1)).toBe(true);
    expect(readyEvents[0].challengerId).toBe("301");
    expect(readyEvents[0].opponentId).toBe("302");

    // Both players join the room the way the client does.
    challenger.emit("join_party", { partyId: partyId1 });
    opponent.emit("join_party", { partyId: partyId1 });
    await waitFor(() => joins.length >= 2);
    expect(joins).toContain("301");
    expect(joins).toContain("302");

    // The lobby directory advertises the resolved pair.
    const entry = lobbyList.filter((l: any) => l.partyId === partyId1).pop();
    expect(entry?.memberCount).toBe(2);
    expect(entry?.gameId).toBe("tekken-3-elite");
  });

  it("relays game state + lobby chat to the pair and spectators but never outsiders", async () => {
    const a = mk(311);
    const b = mk(312);
    const third = mk(313);
    const spect = mk(314);
    await Promise.all([connect(a), connect(b), connect(third), connect(spect)]);

    const partyId = provisionChallengeLobby({
      id: 878,
      fromUserId: "311",
      toUserId: "312",
      gameId: "mortal-kombat-2-elite",
    })!;
    a.emit("join_party", { partyId });
    b.emit("join_party", { partyId });

    const bStates: any[] = [];
    const spectStates: any[] = [];
    const bChat: any[] = [];
    b.on("game_state_update", (u: any) => bStates.push(u));
    spect.on("game_state_update", (u: any) => spectStates.push(u));
    b.on("lobby_chat_message", (m: any) => bChat.push(m));

    // Let room joins settle before scoring.
    await new Promise((r) => setTimeout(r, 300));

    a.emit("game_state_update", { lobbyId: partyId, score: 42 });
    a.emit("lobby_chat_message", {
      lobbyId: partyId,
      text: "GG",
      id: "m1",
      timestamp: Date.now(),
    });
    await waitFor(() => bStates.length >= 1 && bChat.length >= 1);

    // Spectator joins, THEN live frames flow to them.
    spect.emit("join_spectate", { lobbyId: partyId });
    await new Promise((r) => setTimeout(r, 300));
    a.emit("game_state_update", { lobbyId: partyId, score: 43 });
    // A non-member who knows the lobbyId cannot inject state or chat.
    third.emit("game_state_update", { lobbyId: partyId, score: 99999 });
    third.emit("lobby_chat_message", {
      lobbyId: partyId,
      text: "injection",
      id: "bad",
    });

    await waitFor(() => spectStates.length >= 1);
    expect(bStates[0].score).toBe(42);
    expect(bStates[0].fromUserId).toBe("311");
    expect(bStates.some((u) => u.score === 43)).toBe(true);
    expect(spectStates.some((u) => u.score === 43)).toBe(true);
    expect(bStates.some((u) => u.score === 99999)).toBe(false);
    expect(spectStates.some((u) => u.score === 99999)).toBe(false);
    expect(bChat[0].text).toBe("GG");
    expect(bChat[0].fromUserId).toBe("311");
    expect(bChat.some((m) => m.text === "injection")).toBe(false);
    // The sender never sees its own packet echoed back.
    const aEchoes: any[] = [];
    a.on("game_state_update", (u: any) => aEchoes.push(u));
    await new Promise((r) => setTimeout(r, 200));
    expect(aEchoes.some((u) => u.score === 42 || u.score === 43)).toBe(false);
  });

  it("ends the whole resolved lobby when either player leaves or disconnects", async () => {
    const a = mk(321);
    const b = mk(322);
    await Promise.all([connect(a), connect(b)]);

    const partyId = provisionChallengeLobby({
      id: 979,
      fromUserId: "321",
      toUserId: "322",
      gameId: "rocket-league",
    })!;
    a.emit("join_party", { partyId });
    b.emit("join_party", { partyId });

    const ended: any[] = [];
    let blobs: any[] = [];
    b.on("party_ended", (d: any) => ended.push(d));
    b.on("lobby_list", (l: any) => {
      if (Array.isArray(l)) blobs = l;
    });

    await new Promise((r) => setTimeout(r, 300));

    // Voluntary leave ends the match for both sides.
    a.emit("leave_party", { partyId });
    await waitFor(() => ended.length >= 1);
    expect(ended[0].partyId).toBe(partyId);
    expect(ended[0].reason).toBe("player_left");
    await waitFor(() => !blobs.some((l: any) => l.partyId === partyId));

    // A fresh pair: disconnecting one side also tears the room down.
    const c = mk(331);
    const d = mk(332);
    await Promise.all([connect(c), connect(d)]);
    const partyId2 = provisionChallengeLobby({
      id: 980,
      fromUserId: "331",
      toUserId: "332",
      gameId: "rocket-league",
    })!;
    c.emit("join_party", { partyId: partyId2 });
    d.emit("join_party", { partyId: partyId2 });
    const ended2: any[] = [];
    d.on("party_ended", (ev: any) => ended2.push(ev));
    await new Promise((r) => setTimeout(r, 300));

    c.close(); // hard disconnect, no leave_party
    await waitFor(() => ended2.length >= 1);
    expect(ended2[0].partyId).toBe(partyId2);
    expect(ended2[0].reason).toBe("disconnected");
  });

  describe("live video signaling (WebRTC relay over Socket.IO)", () => {
    const liveRow = (over: Record<string, unknown> = {}) => ({
      id: 5,
      shareToken: "tok_live",
      hostId: "301",
      hostDisplayName: "HOST",
      platform: "smuve",
      gameId: null,
      lobbyId: null,
      payload: {},
      active: true,
      startedAt: new Date().toISOString(),
      endedAt: null,
      viewerJoins: 0,
      shareUrl: "https://smuvejeffpresents.com/tha-spot?live=tok_live",
      ...over,
    });
    const joined: ReturnType<typeof mk>[] = [];
    const pair = (hostId: number, viewerId: number) => {
      // The server notifies the host through the live row's hostId, so each
      // pair must own a row that points at that host's user room.
      const row = liveRow({ hostId: String(hostId) });
      (findStreamByToken as jest.Mock).mockResolvedValue(row);
      (resolveViewerJoin as jest.Mock).mockResolvedValue(row);
      const host = mk(hostId);
      const viewer = mk(viewerId);
      joined.push(host, viewer);
      return [host, viewer] as const;
    };
    const once = <T>(
      client: ReturnType<typeof mk>,
      event: string,
    ): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const handler = (data: T) => {
          clearTimeout(timer);
          client.off(event, handler);
          resolve(data);
        };
        const timer = setTimeout(() => {
          client.off(event, handler);
          reject(new Error(`timed out waiting for ${event}`));
        }, 4000);
        client.on(event, handler);
      });
    const settle = (ms = 120) => new Promise((r) => setTimeout(r, ms));
    // Share-link visitors have no account: their handshake proves the token.
    const mkGuest = (liveToken: string) => {
      const client = ioClient(url(), {
        auth: { liveToken },
        transports: ["websocket", "polling"],
      });
      joined.push(client);
      return client;
    };

    beforeEach(() => {
      (findStreamByToken as jest.Mock).mockResolvedValue(liveRow());
      (resolveViewerJoin as jest.Mock).mockResolvedValue(liveRow());
    });

    afterEach(() => {
      // Leave explicitly while the socket is still open: a bare close now
      // schedules the 30s host-drop grace timer, which would outlive the test.
      joined.forEach((client) => {
        if (client.connected) client.emit("live_stream_host_leave", {});
        client.close();
      });
      joined.length = 0;
      (findStreamByToken as jest.Mock).mockReset().mockResolvedValue(null);
      (resolveViewerJoin as jest.Mock).mockReset().mockResolvedValue(liveRow());
    });

    it("delivers live chat to the host and viewers, not to outsiders", async () => {
      const [host, viewer] = pair(321, 322);
      const outsider = mk(323);
      joined.push(outsider);
      await Promise.all([connect(host), connect(viewer), connect(outsider)]);

      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      const okP = once<any>(viewer, "live_stream_watch_ok");
      viewer.emit("live_stream_watch", { token: "tok_live" });
      await okP;

      let leaked = false;
      outsider.on("live_stream_chat_message", () => {
        leaked = true;
      });
      const hostChatP = once<any>(host, "live_stream_chat_message");
      const viewerChatP = once<any>(viewer, "live_stream_chat_message");
      viewer.emit("live_stream_chat", { message: "  hello room  " });
      const [toHost, toViewer] = await Promise.all([hostChatP, viewerChatP]);

      expect(toHost.streamId).toBe(5);
      expect(toHost.fromUserId).toBe("322");
      expect(toHost.message).toBe("hello room");
      expect(toViewer.message).toBe("hello room");

      outsider.emit("live_stream_chat", { message: "not in the room" });
      await settle();
      expect(leaked).toBe(false);
    });

    it("relays an offer, answer and ICE between one host and one viewer", async () => {
      const [host, viewer] = pair(301, 302);
      await Promise.all([connect(host), connect(viewer)]);

      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();

      const joinedP = once<{ socketId: string; streamId: number }>(
        host,
        "live_stream_viewer_joined",
      );
      const okP = once<{ streamId: number; streamToken: string }>(
        viewer,
        "live_stream_watch_ok",
      );
      viewer.emit("live_stream_watch", { token: "tok_live" });
      const [viewerJoined, watchOk] = await Promise.all([joinedP, okP]);
      expect(watchOk.streamId).toBe(5);
      expect(watchOk.streamToken).toBe("tok_live");
      expect(viewerJoined.streamId).toBe(5);
      expect(viewerJoined.socketId).toBe(viewer.id);

      const offerP = once<any>(viewer, "live_webrtc_offer");
      host.emit("live_webrtc_offer", {
        token: "tok_live",
        toSocketId: viewerJoined.socketId,
        sdp: { type: "offer", sdp: "v=0 offer" },
      });
      const offer = await offerP;
      expect(offer.fromSocketId).toBe(host.id);
      expect(offer.streamToken).toBe("tok_live");
      expect(offer.sdp).toEqual({ type: "offer", sdp: "v=0 offer" });

      const answerP = once<any>(host, "live_webrtc_answer");
      viewer.emit("live_webrtc_answer", {
        token: "tok_live",
        sdp: { type: "answer", sdp: "v=0 answer" },
      });
      const answer = await answerP;
      expect(answer.fromSocketId).toBe(viewer.id);
      expect(answer.sdp).toEqual({ type: "answer", sdp: "v=0 answer" });

      const toHostP = once<any>(host, "live_webrtc_ice");
      viewer.emit("live_webrtc_ice", {
        token: "tok_live",
        candidate: { candidate: "candidate:1", sdpMid: "0", sdpMLineIndex: 0 },
      });
      const toHost = await toHostP;
      expect(toHost.fromSocketId).toBe(viewer.id);
      expect(toHost.candidate.candidate).toBe("candidate:1");

      const toViewerP = once<any>(viewer, "live_webrtc_ice");
      host.emit("live_webrtc_ice", {
        token: "tok_live",
        toSocketId: viewerJoined.socketId,
        candidate: { candidate: "candidate:2", sdpMid: "0", sdpMLineIndex: 0 },
      });
      const toViewer = await toViewerP;
      expect(toViewer.fromSocketId).toBe(host.id);
      expect(toViewer.candidate.candidate).toBe("candidate:2");
    });

    it("relays the host source switch to every watcher in the live room", async () => {
      const [host, viewer] = pair(401, 402);
      await Promise.all([connect(host), connect(viewer)]);

      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      viewer.emit("live_stream_watch", { token: "tok_live" });
      await settle();

      const changedP = once<any>(viewer, "live_stream_source_changed");
      host.emit("live_stream_source", {
        token: "tok_live",
        videoSource: "screen",
        screenAudioOnly: true,
      });
      const changed = await changedP;
      expect(changed.streamId).toBe(5);
      expect(changed.streamToken).toBe("tok_live");
      expect(changed.videoSource).toBe("screen");
      expect(changed.screenAudioOnly).toBe(true);

      // The host never hears its own announcement back.
      let echoed = false;
      host.on("live_stream_source_changed", () => {
        echoed = true;
      });
      host.emit("live_stream_source", {
        token: "tok_live",
        videoSource: "camera",
        screenAudioOnly: false,
      });
      await settle();
      expect(echoed).toBe(false);
    });

    it("ignores source announcements from sockets that are not the host", async () => {
      const [host, viewer] = pair(403, 404);
      await Promise.all([connect(host), connect(viewer)]);

      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      viewer.emit("live_stream_watch", { token: "tok_live" });
      await settle();

      let changed = false;
      host.on("live_stream_source_changed", () => {
        changed = true;
      });
      viewer.emit("live_stream_source", {
        token: "tok_live",
        videoSource: "screen",
        screenAudioOnly: true,
      });
      await settle(300);
      expect(changed).toBe(false);
    });

    it("admits a share-link guest and lets it watch without an account", async () => {
      const host = mk(311);
      const guest = mkGuest("tok_live");
      joined.push(host);
      (findStreamByToken as jest.Mock).mockResolvedValue(
        liveRow({ hostId: "311" }),
      );
      (resolveViewerJoin as jest.Mock).mockResolvedValue(
        liveRow({ hostId: "311" }),
      );
      await Promise.all([connect(host), connect(guest)]);

      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();

      const joinedP = once<{ socketId: string }>(
        host,
        "live_stream_viewer_joined",
      );
      const okP = once<{ streamId: number }>(guest, "live_stream_watch_ok");
      guest.emit("live_stream_watch", { token: "tok_live" });
      const [viewerJoined, ok] = await Promise.all([joinedP, okP]);
      expect(ok.streamId).toBe(5);
      expect(viewerJoined.socketId).toBe(guest.id);

      // Guest sockets get no social surface at all.
      let lobbySeen = false;
      guest.on("lobby_list", () => {
        lobbySeen = true;
      });
      guest.emit("register_presence", { userId: "999", metadata: {} });
      await settle();
      expect(lobbySeen).toBe(false);
    });

    it("refuses a guest handshake whose share token is not a live stream", async () => {
      (findStreamByToken as jest.Mock).mockResolvedValue(null);
      const guest = mkGuest("bogus_token");
      await expect(connect(guest)).rejects.toThrow();
    });

    it("replays the host's live picture to a viewer who joins after the switch", async () => {
      const [host, viewer] = pair(321, 322);
      await Promise.all([connect(host), connect(viewer)]);

      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      host.emit("live_stream_source", {
        token: "tok_live",
        videoSource: "screen",
        screenAudioOnly: true,
      });
      await settle();

      const okP = once<{ videoSource?: string; screenAudioOnly?: boolean }>(
        viewer,
        "live_stream_watch_ok",
      );
      viewer.emit("live_stream_watch", { token: "tok_live" });
      const ok = await okP;
      expect(ok.videoSource).toBe("screen");
      expect(ok.screenAudioOnly).toBe(true);
    });

    it("announces a new broadcast to the friends lookup wired at boot", async () => {
      const notifier = jest.fn(async () => undefined);
      setFriendLiveNotifier(notifier);

      await announceFriendWentLive("321", {
        shareToken: "tok_live",
        platform: "smuve",
        hostDisplayName: "NOVA",
      });

      expect(notifier).toHaveBeenCalledWith("321", {
        shareToken: "tok_live",
        platform: "smuve",
        hostDisplayName: "NOVA",
      });
      setFriendLiveNotifier(null);
    });

    it("never announces a broadcast that has no share token", async () => {
      const notifier = jest.fn(async () => undefined);
      setFriendLiveNotifier(notifier);
      await announceFriendWentLive("321", { shareToken: "" });
      expect(notifier).not.toHaveBeenCalled();
      setFriendLiveNotifier(null);
    });

    it("tells the host when a viewer socket drops", async () => {
      const [host, viewer] = pair(331, 332);
      await Promise.all([connect(host), connect(viewer)]);
      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      viewer.emit("live_stream_watch", { token: "tok_live" });
      await settle();

      const leftP = once<any>(host, "live_stream_viewer_left");
      // socket.io clears `id` on disconnect, so capture it first.
      const viewerId = viewer.id;
      viewer.close();
      const left = await leftP;
      expect(left.socketId).toBe(viewerId);
      expect(left.streamId).toBe(5);
    });

    it("refuses offers from a socket that is not the stream host", async () => {
      const [host, viewer] = pair(303, 304);
      const intruder = mk(305);
      await Promise.all([connect(host), connect(viewer), connect(intruder)]);

      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      const joinedP = once<{ socketId: string }>(
        host,
        "live_stream_viewer_joined",
      );
      viewer.emit("live_stream_watch", { token: "tok_live" });
      const viewerJoined = await joinedP;

      const offers: any[] = [];
      viewer.on("live_webrtc_offer", (data: any) => offers.push(data));
      intruder.emit("live_webrtc_offer", {
        token: "tok_live",
        toSocketId: viewerJoined.socketId,
        sdp: { type: "offer", sdp: "v=0 forged" },
      });
      // A viewer cannot spoof an offer either.
      viewer.emit("live_webrtc_offer", {
        token: "tok_live",
        toSocketId: viewerJoined.socketId,
        sdp: { type: "offer", sdp: "v=0 self" },
      });
      await settle(300);
      expect(offers).toHaveLength(0);
      intruder.close();
    });

    it("tells a viewer when the stream has already ended", async () => {
      const viewer = mk(306);
      joined.push(viewer);
      await connect(viewer);
      (resolveViewerJoin as jest.Mock).mockRejectedValueOnce(
        Object.assign(new Error("ended"), { statusCode: 410 }),
      );
      const failedP = once<any>(viewer, "live_stream_watch_failed");
      viewer.emit("live_stream_watch", { token: "tok_live" });
      const failed = await failedP;
      expect(failed.error).toBe("ended");
    });

    it("rejects malformed SDP instead of relaying it", async () => {
      const [host, viewer] = pair(307, 308);
      await Promise.all([connect(host), connect(viewer)]);
      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      const joinedP = once<{ socketId: string }>(
        host,
        "live_stream_viewer_joined",
      );
      viewer.emit("live_stream_watch", { token: "tok_live" });
      const viewerJoined = await joinedP;

      const offers: any[] = [];
      viewer.on("live_webrtc_offer", (data: any) => offers.push(data));
      host.emit("live_webrtc_offer", {
        token: "tok_live",
        toSocketId: viewerJoined.socketId,
        sdp: { type: "answer", sdp: "wrong-type" },
      });
      host.emit("live_webrtc_offer", {
        token: "tok_live",
        toSocketId: viewerJoined.socketId,
        sdp: { type: "offer" },
      });
      await settle(300);
      expect(offers).toHaveLength(0);
    });

    it("retires the friend cards pointing at the stream it just ended", async () => {
      const endNotifier = jest.fn().mockResolvedValue(undefined);
      setFriendLiveEndNotifier(endNotifier);
      (getCurrentLiveStream as jest.Mock).mockResolvedValueOnce({
        shareToken: "tok_live",
      });
      const [host] = pair(351, 352);
      await connect(host);
      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();

      host.emit("live_stream_end", {});
      await settle();

      expect(endNotifier).toHaveBeenCalledWith("351", "tok_live");
      setFriendLiveEndNotifier(null);
    });


    it("signals a recoverable drop, keeps the room through grace, then ends it", async () => {
      process.env.LIVE_HOST_DROP_GRACE_MS = "600";
      const [host, viewer] = pair(341, 342);
      await Promise.all([connect(host), connect(viewer)]);
      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      viewer.emit("live_stream_watch", { token: "tok_live" });
      await settle();

      let ended: any = null;
      viewer.on("live_stream_ended", (data: any) => {
        ended = data;
      });
      const droppedP = once<any>(viewer, "live_stream_host_dropped");
      host.close();
      const dropped = await droppedP;
      expect(dropped.streamId).toBe(5);
      expect(dropped.streamToken).toBe("tok_live");

      // The drop is recoverable: the room must not end immediately.
      await settle(150);
      expect(ended).toBeNull();

      // ...but it does end when the grace window expires with no return.
      await settle(900);
      expect(ended?.streamId).toBe(5);
      delete process.env.LIVE_HOST_DROP_GRACE_MS;
    });

    it("keeps the row and re-offers when the host reconnects inside grace", async () => {
      process.env.LIVE_HOST_DROP_GRACE_MS = "300";
      const [host, viewer] = pair(355, 356);
      await Promise.all([connect(host), connect(viewer)]);
      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      viewer.emit("live_stream_watch", { token: "tok_live" });
      await settle();

      let ended = false;
      viewer.on("live_stream_ended", () => {
        ended = true;
      });
      const droppedP = once<any>(viewer, "live_stream_host_dropped");
      host.close();
      await droppedP;

      const returning = mk(355);
      joined.push(returning);
      await connect(returning);
      const rejoinP = once<{ socketId: string }>(
        returning,
        "live_stream_viewer_joined",
      );
      returning.emit("live_stream_host_join", { token: "tok_live" });
      const rejoin = await rejoinP;
      expect(rejoin.socketId).toBe(viewer.id);
      await settle(700);

      const ends = (endLiveStream as jest.Mock).mock.calls.filter(
        ([hostId]) => hostId === "355",
      );
      expect(ends).toHaveLength(0);
      expect(ended).toBe(false);
      delete process.env.LIVE_HOST_DROP_GRACE_MS;
    });

    it("tells the host when a share-link guest drops", async () => {
      const host = mk(313);
      joined.push(host);
      (findStreamByToken as jest.Mock).mockResolvedValue(
        liveRow({ hostId: "313" }),
      );
      (resolveViewerJoin as jest.Mock).mockResolvedValue(
        liveRow({ hostId: "313" }),
      );
      const guest = mkGuest("tok_live");
      await Promise.all([connect(host), connect(guest)]);

      host.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      const joinedP = once<{ socketId: string }>(
        host,
        "live_stream_viewer_joined",
      );
      guest.emit("live_stream_watch", { token: "tok_live" });
      await joinedP;

      const leftP = once<any>(host, "live_stream_viewer_left");
      const guestId = guest.id;
      guest.close();
      const left = await leftP;
      expect(left.socketId).toBe(guestId);
      expect(left.streamId).toBe(5);
    });

    it("elects one host socket and makes the previous tab stand down", async () => {
      const first = mk(361);
      const second = mk(361);
      const viewer = mk(362);
      joined.push(first, second, viewer);
      (findStreamByToken as jest.Mock).mockResolvedValue(
        liveRow({ hostId: "361" }),
      );
      (resolveViewerJoin as jest.Mock).mockResolvedValue(
        liveRow({ hostId: "361" }),
      );
      await Promise.all([connect(first), connect(second), connect(viewer)]);

      first.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      const replacedP = once<any>(first, "live_stream_host_replaced");
      second.emit("live_stream_host_join", { token: "tok_live" });
      const replaced = await replacedP;
      expect(replaced.streamId).toBe(5);
      expect(replaced.streamToken).toBe("tok_live");
      await settle();

      const firstSawJoin = jest.fn();
      first.on("live_stream_viewer_joined", firstSawJoin);
      const joinedP = once<{ socketId: string }>(
        second,
        "live_stream_viewer_joined",
      );
      viewer.emit("live_stream_watch", { token: "tok_live" });
      const viewerJoined = await joinedP;
      expect(viewerJoined.socketId).toBe(viewer.id);
      expect(firstSawJoin).not.toHaveBeenCalled();

      // The replaced tab can no longer inject an offer into this room.
      const offers: any[] = [];
      viewer.on("live_webrtc_offer", (data: any) => offers.push(data));
      first.emit("live_webrtc_offer", {
        token: "tok_live",
        toSocketId: viewer.id,
        sdp: { type: "offer", sdp: "v=0 replaced" },
      });
      await settle(200);
      expect(offers).toHaveLength(0);

      // The elected host still can.
      const offerP = once<any>(viewer, "live_webrtc_offer");
      second.emit("live_webrtc_offer", {
        token: "tok_live",
        toSocketId: viewer.id,
        sdp: { type: "offer", sdp: "v=0 elected" },
      });
      const offer = await offerP;
      expect(offer.fromSocketId).toBe(second.id);
    });

    it("keeps the room open when a rebuilt host socket re-registers", async () => {
      const [first, viewer] = pair(371, 372);
      await Promise.all([connect(first), connect(viewer)]);

      first.emit("live_stream_host_join", { token: "tok_live" });
      await settle();
      const viewerJoinedP = once<{ socketId: string }>(
        first,
        "live_stream_viewer_joined",
      );
      viewer.emit("live_stream_watch", { token: "tok_live" });
      await viewerJoinedP;

      let ended = false;
      viewer.on("live_stream_ended", () => {
        ended = true;
      });

      const rebuilt = mk(371);
      joined.push(rebuilt);
      await connect(rebuilt);
      const replacedP = once<any>(first, "live_stream_host_replaced");
      const rejoinP = once<{ socketId: string }>(
        rebuilt,
        "live_stream_viewer_joined",
      );
      rebuilt.emit("live_stream_host_join", { token: "tok_live" });
      const [replaced, rejoin] = await Promise.all([replacedP, rejoinP]);

      expect(replaced.streamToken).toBe("tok_live");
      expect(rejoin.socketId).toBe(viewer.id);
      await settle(250);
      expect(ended).toBe(false);
    });

    it("keys REST and socket redeems on the same per-viewer id", async () => {
      const guest = mkGuest("tok_live");
      await connect(guest);
      (redeemViewerJoin as jest.Mock).mockClear();

      const redeemedP = once<any>(guest, "live_stream_redeem_ok");
      guest.emit("live_stream_redeem", {
        token: "tok_live",
        viewerId: "guest:shared-guest",
      });
      await redeemedP;
      expect(redeemViewerJoin).toHaveBeenLastCalledWith(
        "tok_live",
        "guest:shared-guest",
      );

      const signedIn = mk(382);
      await connect(signedIn);
      const signedInP = once<any>(signedIn, "live_stream_redeem_ok");
      signedIn.emit("live_stream_redeem", {
        token: "tok_live",
        viewerId: "guest:spoofed",
      });
      await signedInP;
      expect(redeemViewerJoin).toHaveBeenLastCalledWith("tok_live", "user:382");
    });});
});
