import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { io as ioClient, type Socket } from "socket.io-client";
import jwt from "jsonwebtoken";
import { setupSocketIO } from "./index";

/**
 * Scripted multi-client load check for the live-stage relay.
 *
 * Eight sender sockets across three accounts (so one account holds several
 * tabs), one observer on the same floor, and a second room that must stay
 * isolated. Each socket sends its own increasing sequence. The observer must
 * receive every socket's stream, with the right sender ids, and no sender may
 * cross into the other room.
 */

// The socket server only touches the database inside handlers (presence sync,
// studio collab) — never during the connection handshake — so a stub
// data-source is enough to exercise the real relay flow.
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
  createChallenge: jest.fn(async () => ({ id: 1 })),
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
  listRoomMessages: jest.fn(async () => []),
  persistRoomMessage: jest.fn(async (input: any) => ({
    id: 1,
    roomId: input.roomId,
    userId: input.userId,
    userName: input.userName || input.userId,
    message: input.message,
    timestamp: Date.now(),
  })),
}));

jest.mock("@/services/studio-collab.service", () => ({
  getStudioMember: jest.fn(async () => ({ status: "active" })),
}));

// The relay check never asserts durability; keep the room store out of its way.
jest.mock("@/services/stage-room-settings.service", () => ({
  loadStageRoomSettings: jest.fn(async () => null),
  saveStageRoomSettings: jest.fn(async () => undefined),
  STAGE_ROOM_SETTINGS_MAX_AGE_MS: 86_400_000,
}));

jest.mock("@/services/live-stream.service", () => ({
  LIVE_STREAM_PLATFORMS: ["smuve"],
  LIVE_GO_LIVE_PLATFORMS: ["smuve"],
  listActiveLiveStreams: jest.fn(async () => []),
  startLiveStream: jest.fn(async () => null),
  getCurrentLiveStream: jest.fn(async () => null),
  endLiveStream: jest.fn(async () => ({ success: true })),
  resolveViewerJoin: jest.fn(async () => null),
  findStreamByToken: jest.fn(async () => null),
  liveViewerKey: jest.fn(() => null),
  redeemViewerJoin: jest.fn(async () => null),
}));

jest.mock("@/services/game-invite.service", () => ({
  issueInvite: jest.fn(async () => null),
  consumeInvite: jest.fn(async () => null),
  resolveInvite: jest.fn(async () => null),
}));

jest.setTimeout(25_000);

interface PosePacket {
  userId: string;
  socketId: string;
  x: number;
  seq: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("stage relay under a scripted multi-client load", () => {
  let httpServer: ReturnType<typeof createServer>;
  let port: number;
  const clients: Socket[] = [];

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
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

  const mk = (userId: number): Socket => {
    const client = ioClient(`http://localhost:${port}`, {
      auth: {
        token: jwt.sign(
          { userId, role: "user" },
          process.env.JWT_SECRET as string,
        ),
      },
      transports: ["websocket", "polling"],
      reconnection: false,
    });
    clients.push(client);
    return client;
  };

  const connect = (client: Socket) =>
    new Promise<void>((resolve, reject) => {
      if (client.connected) {
        resolve();
        return;
      }
      client.once("connect", () => resolve());
      client.once("connect_error", (error) => reject(error));
    });

  const join = async (client: Socket, roomId: string): Promise<void> => {
    client.emit("join_room", roomId);
    // The server joins the socket before it asks for history, and the history
    // load is mocked, so a short settle is enough to be sure the seat exists.
    await sleep(120);
  };

  it("delivers every socket's stream in order and never crosses rooms", async () => {
    // Three accounts, eight performing tabs: 101 and 102 hold three tabs each.
    const senders: { client: Socket; userId: number }[] = [
      { client: mk(101), userId: 101 },
      { client: mk(101), userId: 101 },
      { client: mk(101), userId: 101 },
      { client: mk(102), userId: 102 },
      { client: mk(102), userId: 102 },
      { client: mk(102), userId: 102 },
      { client: mk(103), userId: 103 },
      { client: mk(103), userId: 103 },
    ];
    const observer = mk(104);
    const otherA = mk(201);
    const otherB = mk(202);

    await Promise.all(
      [...senders.map((entry) => entry.client), observer, otherA, otherB].map(
        connect,
      ),
    );

    const expectedBySocket = new Map<string, number>();
    for (const entry of senders) {
      if (!entry.client.id) throw new Error("sender has no socket id");
      expectedBySocket.set(entry.client.id, entry.userId);
    }

    await Promise.all(
      senders.map((entry) => join(entry.client, "load-lab")),
    );
    await join(observer, "load-lab");
    await join(otherA, "load-other");
    await join(otherB, "load-other");

    const seenByObserver: PosePacket[] = [];
    const seenByRoomA: PosePacket[] = [];
    const seenByRoomB: PosePacket[] = [];
    observer.on("stage_room_pose", (pose: PosePacket) =>
      seenByObserver.push(pose),
    );
    otherA.on("stage_room_pose", (pose: PosePacket) => seenByRoomB.push(pose));
    otherB.on("stage_room_pose", (pose: PosePacket) => seenByRoomB.push(pose));
    senders[0].client.on("stage_room_pose", (pose: PosePacket) =>
      seenByRoomA.push(pose),
    );

    const SENT_PER_SOCKET = 40;
    await Promise.all(
      senders.map(async (entry, index) => {
        for (let seq = 1; seq <= SENT_PER_SOCKET; seq += 1) {
          entry.client.emit("stage_room_pose", {
            x: index + seq / 1000,
            z: 0,
            heading: 0,
            speed: 1,
            seq,
          });
          await sleep(5);
        }
      }),
    );

    const expectedTotal = senders.length * SENT_PER_SOCKET;
    const deadline = Date.now() + 8_000;
    while (seenByObserver.length < expectedTotal && Date.now() < deadline) {
      await sleep(50);
    }
    // Let any straggler land before the final count.
    await sleep(150);

    // 1. The observer saw every socket, with enough packets to call the relay
    // healthy (95% of everything that was accepted).
    expect(seenByObserver.length).toBeGreaterThanOrEqual(
      Math.ceil(expectedTotal * 0.95),
    );
    const observedSockets = new Set(seenByObserver.map((pose) => pose.socketId));
    expect(observedSockets.size).toBe(senders.length);
    for (const socketId of expectedBySocket.keys()) {
      expect(observedSockets.has(socketId)).toBe(true);
    }

    // 2. Every packet names the right account and the right sending socket.
    for (const pose of seenByObserver) {
      // The relay carries the account id as the auth layer stored it; compare
      // both sides as text so a numeric id is not read as a different user.
      expect(String(pose.userId)).toBe(
        String(expectedBySocket.get(pose.socketId)),
      );
    }

    // 3. Each socket's sequence arrives in order, and none was lost.
    const seqsBySocket = new Map<string, number[]>();
    for (const pose of seenByObserver) {
      const list = seqsBySocket.get(pose.socketId) ?? [];
      list.push(pose.seq);
      seqsBySocket.set(pose.socketId, list);
    }
    for (const [socketId, seqs] of seqsBySocket) {
      expect(seqs).toHaveLength(SENT_PER_SOCKET);
      for (let index = 1; index < seqs.length; index += 1) {
        expect(seqs[index]).toBeGreaterThan(seqs[index - 1]);
      }
      // The sender's identity is stable for the whole run.
      expect(seqs[0]).toBe(1);
      expect(seqs[seqs.length - 1]).toBe(SENT_PER_SOCKET);
      expect(expectedBySocket.has(socketId)).toBe(true);
    }

    // 4. A peer in the same room sees the other senders too, never itself.
    expect(seenByRoomA.length).toBeGreaterThan(0);
    for (const pose of seenByRoomA) {
      expect(pose.socketId).not.toBe(senders[0].client.id);
      expect([101, 102, 103]).toContain(Number(pose.userId));
    }

    // 5. The second room only ever hears its own two artists.
    await Promise.all([
      (async () => {
        for (let seq = 1; seq <= 5; seq += 1) {
          otherA.emit("stage_room_pose", {
            x: 9,
            z: 0,
            heading: 0,
            speed: 1,
            seq,
          });
          otherB.emit("stage_room_pose", {
            x: 8,
            z: 0,
            heading: 0,
            speed: 1,
            seq,
          });
          await sleep(10);
        }
      })(),
    ]);
    await sleep(200);
    expect(seenByRoomB.length).toBe(10);
    for (const pose of seenByRoomB) {
      expect([201, 202]).toContain(Number(pose.userId));
    }
    // Room A's trail never leaked into room B, and room B never leaked into A.
    expect(
      seenByObserver.some((pose) => [201, 202].includes(Number(pose.userId))),
    ).toBe(false);
    expect(
      seenByRoomB.some((pose) => [101, 102, 103].includes(Number(pose.userId))),
    ).toBe(false);

    // Report the measured delivery rate for the run log.
    console.log(
      `[stage-load] observer ${seenByObserver.length}/${expectedTotal} ` +
        `(${((seenByObserver.length / expectedTotal) * 100).toFixed(1)}%), ` +
        `${observedSockets.size} sockets, ${seenByRoomB.length}/10 in room B`,
    );
  });
});
