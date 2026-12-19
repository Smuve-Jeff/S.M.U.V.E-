import { randomUUID } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { Server, type Socket } from "socket.io";
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "@/config/env";
import { AppDataSource } from "@/database/data-source";
// Type-only — resolved by entity name at runtime (see account-token.service).
import type { User } from "@/entities/User";
import {
  activateSessionMember,
  buildSessionSyncPayload,
  createChallenge,
  createStudioSession,
  filterBlocked,
  hasStudioPermission,
  isEitherBlocked,
  listRoomMessages,
  markStudioSessionInviteNotificationsRead,
  persistMessage,
  persistNotification,
  persistRoomMessage,
  upsertSessionMember,
} from "@/services";
import { getStudioMember } from "@/services/studio-collab.service";
import {
  loadStageRoomSettings,
  saveStageRoomSettings,
  type PersistedStageRoomSettings,
} from "@/services/stage-room-settings.service";
import {
  issueInvite as issueInviteRecord,
  consumeInvite as consumeInviteRecord,
  resolveInvite as resolveInviteRecord,
} from "@/services/game-invite.service";
import {
  endLiveStream,
  findStreamByToken,
  getCurrentLiveStream,
  resolveViewerJoin,
  redeemViewerJoin,
  liveViewerKey,
  startLiveStream,
} from "@/services/live-stream.service";
import type { InviteMode } from "@/services/game-invite.service";
import type { AuthUser } from "@/types";

interface PresenceMeta {
  artistName?: string;
  primaryGenre?: string;
  avatarImage?: string;
  location?: string;
  profileSetupCompleted?: boolean;
  eliteScore?: number;
  squadCount?: number;
  /** Live-stream identity, broadcast so peers can discover the stream. */
  live?: boolean;
  livePlatform?: string;
  liveShareToken?: string;
  liveGameId?: string;
  [key: string]: unknown;
}

interface PartyMember {
  userId: string;
  artistName?: string;
}

interface Party {
  leaderId: string;
  members: PartyMember[];
  gameId: string;
}

interface QueueEntry {
  userId: string;
  socketId: string;
  timestamp: number;
}

const getStudioRoom = (sessionId: string) => `session:${sessionId}`;
const getPartyRoom = (partyId: string) => `party:${partyId}`;
const MAX_CHAT_MESSAGE_LENGTH = 2000;

// ── Live-video relay (WebRTC signaling only; media is peer-to-peer) ──
// Every viewer gets its own peer connection from the host, so the room is
// capped to keep a single host from melting a phone.
const LIVE_MAX_VIEWERS = 8;
const LIVE_SDP_MAX_LENGTH = 64_000;
const LIVE_ICE_MAX_LENGTH = 2_000;
const getLiveRoom = (streamId: number) => `live:${streamId}`;

interface LiveRelayInfo {
  userId: string;
  hostId: string;
  streamId: number;
  token: string;
}

const liveHosts = new Map<string, LiveRelayInfo>();
const liveViewers = new Map<string, LiveRelayInfo>();
/**
 * The one host socket allowed to broadcast each stream. A host can hold more
 * than one socket (two tabs, a social and a console connection), and without
 * an election both receive every viewer and both answer the same offer. The
 * newest registration wins; the previous socket is told to stand down.
 */
const primaryHosts = new Map<number, string>();
/**
 * Last camera/screen announcement per stream. The live event is transient, so
 * a viewer who joins after the switch would otherwise show the stale picture
 * (black, when the host went live already sharing the game screen) until the
 * host switched again. Replayed in `live_stream_watch_ok`.
 */
const liveSources = new Map<
  number,
  { videoSource: "camera" | "screen"; screenAudioOnly: boolean }
>();
/**
 * How long a broadcast survives its host socket dropping. A phone that
 * backgrounds, a laptop that sleeps or a page refresh all look like a lost
 * host for a moment; ending the room at once would kill every viewer. The
 * host's re-registration cancels the timer.
 */
const hostDropGraceMs = (): number => {
  const configured = Number(process.env.LIVE_HOST_DROP_GRACE_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : 30_000;
};
interface HostDropLease {
  timer: ReturnType<typeof setTimeout>;
  hostId: string;
}
const hostDropTimers = new Map<number, HostDropLease>();
/** Broadcasts whose host is only known from presence, keyed by user. */
const presenceHostEndTimers = new Map<string, ReturnType<typeof setTimeout>>();

const cancelHostDropGrace = (streamId: number): void => {
  const lease = hostDropTimers.get(streamId);
  if (!lease) return;
  clearTimeout(lease.timer);
  hostDropTimers.delete(streamId);
};

const cancelPresenceHostEnd = (userId: string): void => {
  const timer = presenceHostEndTimers.get(userId);
  if (!timer) return;
  clearTimeout(timer);
  presenceHostEndTimers.delete(userId);
};

/**
 * The host's socket is gone: give them the grace window to come back, then
 * close the room AND the row.
 *
 * Emitting only the room event used to leave the row active, so the broadcast
 * stayed in the directory, its share link still resolved to a host who would
 * never offer, and friends kept a card for a stream that was over.
 */
const scheduleHostDropGrace = (streamId: number, hostId: string): void => {
  cancelHostDropGrace(streamId);
  const timer = setTimeout(() => {
    hostDropTimers.delete(streamId);
    // A host socket that came back owns the room again.
    const stillHosted = [...liveHosts.values()].some(
      (host) => host.streamId === streamId,
    );
    if (stillHosted) return;
    primaryHosts.delete(streamId);
    liveSources.delete(streamId);
    ioServer?.to(getLiveRoom(streamId)).emit("live_stream_ended", { streamId });
    // The cursor is already gone, so the row has to be found by host id.
    void endStreamAndRetireCard(hostId).catch(() => undefined);
  }, hostDropGraceMs());
  hostDropTimers.set(streamId, { timer, hostId });
};

/**
 * Same grace for a host that is live only in presence — a broadcast started
 * from the legacy socket event never registers a relay socket. Their row is
 * closed only if they have not come back by the time it expires.
 */
const schedulePresenceHostEnd = (
  userId: string,
  isStillLive: () => boolean,
): void => {
  cancelPresenceHostEnd(userId);
  const timer = setTimeout(() => {
    presenceHostEndTimers.delete(userId);
    if (isStillLive()) return;
    void (async () => {
      try {
        const row = await Promise.resolve(getCurrentLiveStream(userId)).catch(
          () => null,
        );
        if (row) {
          const streamId = Number(row.id);
          primaryHosts.delete(streamId);
          liveSources.delete(streamId);
          ioServer
            ?.to(getLiveRoom(streamId))
            .emit("live_stream_ended", { streamId });
        }
        await endStreamAndRetireCard(userId);
      } catch {
        /* the next presence sync closes the row if this one could not */
      }
    })();
  }, hostDropGraceMs());
  presenceHostEndTimers.set(userId, timer);
};

export interface LiveStreamAnnouncement {
  shareToken: string;
  platform?: string;
  gameId?: string | null;
  hostDisplayName?: string;
}

/**
 * Who a new broadcast should be announced to. Wired at boot by the friend
 * notifier, which owns the entity-backed friend query — this module stays
 * free of entity imports so the socket layer can be loaded on its own.
 */
export type FriendLiveNotifier = (
  hostId: string,
  stream: LiveStreamAnnouncement,
) => Promise<void>;

let friendLiveNotifier: FriendLiveNotifier | null = null;

export const setFriendLiveNotifier = (
  notifier: FriendLiveNotifier | null,
): void => {
  friendLiveNotifier = notifier;
};

/** Told when a broadcast closes, so a held join card can be retired. */
export type FriendLiveEndNotifier = (
  hostId: string,
  shareToken: string,
) => Promise<void>;

let friendLiveEndNotifier: FriendLiveEndNotifier | null = null;

export const setFriendLiveEndNotifier = (
  notifier: FriendLiveEndNotifier | null,
): void => {
  friendLiveEndNotifier = notifier;
};

/** Whether a user currently holds at least one socket. */
export const isUserOnline = (userId: string): boolean => {
  const room = ioServer?.sockets.adapter.rooms.get(String(userId));
  return (room?.size ?? 0) > 0;
};

/** Emit to every socket a user holds (their presence room). */
export const emitToUser = (
  userId: string,
  event: string,
  payload: unknown,
): void => {
  ioServer?.to(String(userId)).emit(event, payload);
};

/**
 * Tell the host's accepted friends that a broadcast just started, so an
 * online friend gets a join card instead of having to notice the LIVE badge.
 * Best effort: presence and the live directory stay the source of truth.
 */
/**
 * Tell the host's accepted friends that a broadcast closed. Best effort: a
 * stale card is a nuisance, never a broken broadcast.
 */
export const announceFriendLiveEnded = async (
  hostId: string,
  shareToken: string,
): Promise<void> => {
  if (!ioServer || !shareToken || !friendLiveEndNotifier) return;
  try {
    await friendLiveEndNotifier(String(hostId), shareToken);
  } catch {
    /* the presence sync prunes the card on the next reconnect */
  }
};

/**
 * End the host's stream and retire the card its friends are holding: the
 * token has to be read before the row is deactivated.
 */
const endStreamAndRetireCard = async (
  hostId: string,
  isAdmin = false,
): Promise<{ success: boolean; streamId: number | null }> => {
  const token = await getCurrentLiveStream(hostId)
    .then((row) => row?.shareToken ?? null)
    .catch(() => null);
  const result = await endLiveStream(hostId, isAdmin);
  if (token) void announceFriendLiveEnded(hostId, token);
  return result;
};

export const announceFriendWentLive = async (
  hostId: string,
  stream: LiveStreamAnnouncement,
): Promise<void> => {
  if (!ioServer || !stream?.shareToken || !friendLiveNotifier) return;
  try {
    await friendLiveNotifier(String(hostId), stream);
  } catch {
    /* presence + directory still carry the broadcast */
  }
};

interface RelaySdp {
  type: "offer" | "answer";
  sdp: string;
}

/** Shape-check SDP before relaying it; never trust a client payload size. */
const parseRelaySdp = (
  input: unknown,
  expected: "offer" | "answer",
): RelaySdp | null => {
  if (!input || typeof input !== "object") return null;
  const value = input as { type?: unknown; sdp?: unknown };
  if (value.type !== expected || typeof value.sdp !== "string") return null;
  if (!value.sdp || value.sdp.length > LIVE_SDP_MAX_LENGTH) return null;
  return { type: expected, sdp: value.sdp };
};

interface RelayCandidate {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment: string | null;
}

const parseRelayCandidate = (input: unknown): RelayCandidate | null => {
  if (!input || typeof input !== "object") return null;
  const value = input as Record<string, unknown>;
  if (typeof value.candidate !== "string") return null;
  if (!value.candidate || value.candidate.length > LIVE_ICE_MAX_LENGTH) {
    return null;
  }
  return {
    candidate: value.candidate,
    sdpMid: typeof value.sdpMid === "string" ? value.sdpMid.slice(0, 64) : null,
    sdpMLineIndex:
      typeof value.sdpMLineIndex === "number" ? value.sdpMLineIndex : null,
    usernameFragment:
      typeof value.usernameFragment === "string"
        ? value.usernameFragment.slice(0, 256)
        : null,
  };
};

/** Sockets currently registered as the host of a stream. */
const hostSocketsFor = (streamId: number): string[] => {
  const ids: string[] = [];
  liveHosts.forEach((info, socketId) => {
    if (info.streamId === streamId) ids.push(socketId);
  });
  return ids;
};

/** The elected host socket for a stream, or null when it has not registered. */
const primaryHostFor = (streamId: number): string | null => {
  const socketId = primaryHosts.get(streamId);
  return socketId && liveHosts.has(socketId) ? socketId : null;
};

/**
 * Host-side notifications go to one socket, never the whole user room:
 * otherwise a replaced tab still receives viewer joins and appears to work.
 */
const hostSocketIdsFor = (streamId: number): string[] => {
  const primary = primaryHostFor(streamId);
  return primary ? [primary] : hostSocketsFor(streamId);
};

// ── Per-user rate limiting (shared across ALL of a user's sockets so
// opening N sockets cannot multiply the budget) ──
const RATE_LIMITS: Record<string, { windowMs: number; max: number }> = {
  send_message: { windowMs: 5_000, max: 8 },
  send_room_message: { windowMs: 5_000, max: 10 },
  stage_room_presence: { windowMs: 10_000, max: 40 },
  stage_room_pose: { windowMs: 10_000, max: 120 },
  stage_room_info: { windowMs: 10_000, max: 10 },
  stage_room_clock: { windowMs: 10_000, max: 20 },
  stage_voice_signal: { windowMs: 10_000, max: 200 },
  send_party_message: { windowMs: 5_000, max: 10 },
  studio_link_phase: { windowMs: 1_000, max: 10 },
  typing: { windowMs: 1_000, max: 3 },
  voice_signal: { windowMs: 1_000, max: 15 },
  challenge_player: { windowMs: 10_000, max: 5 },
  neural_sync_request: { windowMs: 10_000, max: 5 },
  neural_sync_approve: { windowMs: 10_000, max: 5 },
  invite_to_party: { windowMs: 10_000, max: 10 },
  invite_to_studio_session: { windowMs: 10_000, max: 10 },
  send_async_packet: { windowMs: 10_000, max: 10 },
  create_party: { windowMs: 10_000, max: 5 },
  queue_for_match: { windowMs: 10_000, max: 5 },
  split_screen_sync: { windowMs: 1_000, max: 30 },
  game_state_update: { windowMs: 1_000, max: 30 },
  replay_snapshot: { windowMs: 1_000, max: 30 },
  party_started: { windowMs: 10_000, max: 5 },
  join_spectate: { windowMs: 10_000, max: 10 },
  spectator_reaction: { windowMs: 10_000, max: 30 },
  live_stream_start: { windowMs: 10_000, max: 3 },
  live_stream_end: { windowMs: 10_000, max: 5 },
  live_stream_redeem: { windowMs: 10_000, max: 10 },
  live_stream_host_join: { windowMs: 10_000, max: 5 },
  live_stream_watch: { windowMs: 10_000, max: 10 },
  live_stream_source: { windowMs: 10_000, max: 10 },
  live_stream_chat: { windowMs: 10_000, max: 10 },
  // A full viewer mesh is ICE-heavy: eight viewers can legitimately produce
  // dozens of candidates per second during setup, and 40/s dropped signaling
  // for later joiners on a perfectly healthy broadcast.
  live_webrtc: { windowMs: 1_000, max: 120 },
};

/** Lobbies are capped so joiners get accurate "full" feedback instead of a silently overflowing room. */
const PARTY_MAX_PLAYERS = 4;
const rateBuckets = new Map<string, Record<string, number[]>>();

/** Sliding-window check; returns true when the user exceeded their budget. */
const isRateLimited = (userId: string, event: string): boolean => {
  const limit = RATE_LIMITS[event];
  if (!limit) return false;
  const now = Date.now();
  let userBuckets = rateBuckets.get(userId);
  if (!userBuckets) {
    userBuckets = {};
    rateBuckets.set(userId, userBuckets);
  }
  const hits = (userBuckets[event] ?? []).filter(
    (t) => now - t < limit.windowMs,
  );
  if (hits.length >= limit.max) {
    userBuckets[event] = hits;
    return true;
  }
  hits.push(now);
  userBuckets[event] = hits;
  return false;
};

function normalizeChatMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const message = value.trim();
  return message ? message.slice(0, MAX_CHAT_MESSAGE_LENGTH) : null;
}

function validSocketId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

/**
 * Module-scoped reference to the active Socket.io server. HTTP routes push
 * realtime events to users through this handle (e.g. challenge responses).
 */
let ioServer: Server | null = null;
let refreshPresence: (() => void) | null = null;

// ── Shared party/lobby registry (module scope) ────────────────────────────
// Lives beside ioServer so HTTP routes (challenge accept) can provision a
// real lobby room for a resolved match. Inside setupSocketIO the per-socket
// handlers mutate the SAME map, so parties created by either path share one
// source of truth for the lobby directory / game-state relay.
const parties = new Map<string, Party>();
/** challenge id -> partyId for lobbies provisioned on challenge accept. */
const challengeLobbyByChallengeId = new Map<string, string>();
/** partyId -> kind for lobbies provisioned by the queue matcher or the
 * challenge-accept path. These are 2-player resolved matches: the whole
 * lobby ends the moment either player leaves or disconnects. */
const resolvedMatchLobbies = new Map<string, "challenge" | "matchmaking">();
/** Resolves an artist name outside the per-connection closure (HTTP-triggered
 * provisioning still shows real names in the lobby directory). */
let resolvePresenceMeta: (userId: string) => {
  artistName?: string;
} = () => ({});

/**
 * Authoritative lobby directory broadcast at module scope so lobbies
 * provisioned by HTTP routes enter the same directory as socket-created ones.
 */
const broadcastLobbyDirectory = (): void => {
  if (!ioServer) return;
  const lobbies = Array.from(parties.entries()).map(([partyId, party]) => ({
    partyId,
    gameId: party.gameId,
    leaderId: party.leaderId,
    leaderName:
      resolvePresenceMeta(party.leaderId).artistName || party.leaderId,
    memberCount: party.members.length,
    maxPlayers: PARTY_MAX_PLAYERS,
    status: "open",
    members: party.members,
  }));
  ioServer.emit("lobby_list", lobbies);
};

/** Notify both sides of a resolved challenge which room to join. */
const emitChallengeLobbyReady = (args: {
  challengerId: string;
  opponentId: string;
  partyId: string;
  gameId: string;
  challengeId: string;
}): void => {
  if (!ioServer) return;
  const payload = {
    partyId: args.partyId,
    gameId: args.gameId,
    challengeId: args.challengeId,
    challengerId: args.challengerId,
    opponentId: args.opponentId,
  };
  ioServer.to(args.challengerId).emit("challenge_lobby_ready", payload);
  ioServer.to(args.opponentId).emit("challenge_lobby_ready", payload);
};

/**
 * Provision a 2-player lobby room for an ACCEPTED challenge. Idempotent per
 * challenge id so concurrent accept paths (REST + socket) converge on one
 * room. Returns the partyId (null when no socket server is up yet).
 */
export const provisionChallengeLobby = (challenge: {
  id: number;
  fromUserId: string;
  toUserId: string;
  gameId: string;
}): string | null => {
  if (!ioServer) return null;
  const challengeId = String(challenge.id);
  const existing = challengeLobbyByChallengeId.get(challengeId);
  if (existing) {
    emitChallengeLobbyReady({
      challengerId: challenge.fromUserId,
      opponentId: challenge.toUserId,
      partyId: existing,
      gameId: challenge.gameId,
      challengeId,
    });
    return existing;
  }
  const partyId = `party_${randomUUID()}`;
  parties.set(partyId, {
    leaderId: challenge.fromUserId,
    gameId: challenge.gameId,
    members: [
      {
        userId: challenge.fromUserId,
        artistName:
          resolvePresenceMeta(challenge.fromUserId).artistName ||
          challenge.fromUserId,
      },
      {
        userId: challenge.toUserId,
        artistName:
          resolvePresenceMeta(challenge.toUserId).artistName ||
          challenge.toUserId,
      },
    ],
  });
  challengeLobbyByChallengeId.set(challengeId, partyId);
  resolvedMatchLobbies.set(partyId, "challenge");
  emitChallengeLobbyReady({
    challengerId: challenge.fromUserId,
    opponentId: challenge.toUserId,
    partyId,
    gameId: challenge.gameId,
    challengeId,
  });
  broadcastLobbyDirectory();
  return partyId;
};

/**
 * End a resolved challenge/matchmaking lobby. A 2-player match cannot
 * continue with one side gone, so the whole room is torn down and the
 * surviving player is told the match ended. Registry entries are dropped
 * so the next challenge/match is never served a stale room.
 */
export const endResolvedMatchLobby = (
  partyId: string,
  reason: "player_left" | "player_vacated" | "disconnected",
): void => {
  const party = parties.get(partyId);
  if (!party || !resolvedMatchLobbies.has(partyId)) return;
  parties.delete(partyId);
  resolvedMatchLobbies.delete(partyId);
  challengeLobbyByChallengeId.forEach((pid, challengeId) => {
    if (pid === partyId) challengeLobbyByChallengeId.delete(challengeId);
  });
  ioServer?.to(getPartyRoom(partyId)).emit("party_ended", { partyId, reason });
};

/**
 * Emit a challenge-response update to both the challenger and the recipient
 * so their inboxes/outgoing-challenge state converge in realtime. When the
 * response ACCEPTS, a real 2-player lobby room is provisioned so both sides
 * land in the SAME match (score sync, lobby chat, spectate discovery).
 */
export const emitChallengeCreated = (challenge: {
  id: number;
  fromUserId: string;
  fromUserName?: string | null;
  toUserId: string;
  gameId: string;
  gameName?: string | null;
  message?: string | null;
  status: string;
  timestamp: number;
}): void => {
  if (!ioServer) return;
  const payload = {
    id: challenge.id,
    fromUserId: challenge.fromUserId,
    fromUserName: challenge.fromUserName || challenge.fromUserId,
    toUserId: challenge.toUserId,
    gameId: challenge.gameId,
    gameName: challenge.gameName || challenge.gameId,
    message: challenge.message || null,
    status: challenge.status,
    timestamp: challenge.timestamp,
  };
  ioServer.to(challenge.toUserId).emit("incoming_challenge", payload);
  ioServer.to(challenge.fromUserId).emit("challenge_persisted", payload);
};

/**
 * Tell a user that someone just sent them a friend request. Targeted at the
 * recipient's personal room so other connected clients never see it.
 */
export const emitFriendRequestReceived = (request: {
  toUserId: string;
  fromUserId: string;
}): void => {
  if (!ioServer) return;
  ioServer.to(String(request.toUserId)).emit("friend_request_received", {
    fromUserId: String(request.fromUserId),
  });
};

/** Recompute personalized presence after a block/unblock changes visibility. */
export const refreshOnlinePresence = (): void => {
  refreshPresence?.();
};

/** Tell a user their friend-request notifications were bulk-marked read. */
export const emitFriendRequestsRead = (userId: string): void => {
  ioServer?.to(String(userId)).emit("friend_requests_read");
};

/** Tell both sides a friend request is no longer actionable. */
export const emitFriendRequestResolved = (
  userId: string,
  otherUserId: string,
): void => {
  if (!ioServer) return;
  ioServer
    .to(String(userId))
    .emit("friend_request_resolved", { otherUserId: String(otherUserId) });
  ioServer
    .to(String(otherUserId))
    .emit("friend_request_resolved", { otherUserId: String(userId) });
};

export const emitChallengeResponse = (challenge: {
  id: number;
  fromUserId: string;
  toUserId: string;
  gameId: string;
  status: string;
  timestamp: number;
}): void => {
  if (!ioServer) return;
  const payload: Record<string, unknown> = {
    id: challenge.id,
    fromUserId: challenge.fromUserId,
    toUserId: challenge.toUserId,
    gameId: challenge.gameId,
    status: challenge.status,
    timestamp: challenge.timestamp,
  };
  if (challenge.status === "accepted") {
    const partyId = provisionChallengeLobby(challenge);
    if (partyId) payload.partyId = partyId;
  }
  ioServer.to(challenge.fromUserId).emit("challenge_response", payload);
  ioServer.to(challenge.toUserId).emit("challenge_response", payload);
};

/**
 * Tell every connected client that the active-stream directory changed.
 * REST start/end paths never touch the socket handlers, so this is what makes
 * a peer's NET directory update immediately instead of on the next poll.
 */
export const emitLiveDirectoryChanged = (
  reason: "started" | "ended",
): void => {
  ioServer?.emit("live_directory_changed", { reason, ts: Date.now() });
};

/**
 * Drop every live realtime connection for an account.
 *
 * Sockets authenticate once, at handshake, so a session revoked mid-connection
 * would otherwise keep receiving that account's rooms until it happened to
 * reconnect. Called from the credential-rotation routes — the same moment the
 * account's HTTP tokens stop working.
 */
export const disconnectUserSockets = (userId: number | string): void => {
  ioServer?.in(String(userId)).disconnectSockets(true);
};

/*
 * Socket.io social + studio-collaboration server, ported from the legacy
 * server/ backend. Attach to the same HTTP server as the REST API.
 */
/**
 * The bounded, wire-safe shape of an artist's live-stage identity.
 *
 * The 3D stage renders every field of this packet, so each one is validated
 * and clamped here: a room is other people's input, and a corrupt or hostile
 * presence packet must only ever produce a valid performer.
 */
interface StageRoomPresencePayload {
  artistName: string;
  avatar: {
    name: string;
    suitColor: string;
    panelColor: string;
    glowColor: string;
    accentColor: string;
    visorColor: string;
    height: number;
    build: number;
    aura: number;
    accessory: string;
  };
  gesture: string;
  gestureSeq?: number;
  mood: string;
  hosting: boolean;
  nowPlaying?: string;
  bpm?: number;
  ts: number;
}

/** A bounded position packet relayed between artists in a stage room. */
interface StageRoomPosePayload {
  x: number;
  z: number;
  heading: number;
  speed: number;
  seq: number;
  gesture?: string;
  gestureSeq?: number;
  ts: number;
}

/** Keep every artist on the visible stage floor, with a little edge clearance. */
const STAGE_PLAY_RADIUS = 4.4;
const STAGE_MAX_SPEED = 4.5;

const STAGE_HEX = /^#[0-9a-f]{6}$/i;
const STAGE_MOVES = new Set(["wave", "point", "spin", "jump"]);
const STAGE_MOODS = new Set(["groove", "hype", "chill"]);
const STAGE_ACCESSORIES = new Set([
  "none",
  "antenna",
  "halo",
  "crown",
  "headphones",
]);

const stageText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const stageColor = (value: unknown, fallback: string): string =>
  typeof value === "string" && STAGE_HEX.test(value.trim())
    ? value.trim().toLowerCase()
    : fallback;

const stageNumber = (
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number,
): number => {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(minimum, Math.min(maximum, numeric));
};

const normalizeStagePose = (data: unknown): StageRoomPosePayload | null => {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  const x = raw.x;
  const z = raw.z;
  const heading = raw.heading;
  const speed = raw.speed;
  const seq = raw.seq;
  if (
    typeof x !== "number" ||
    typeof z !== "number" ||
    typeof heading !== "number" ||
    typeof speed !== "number" ||
    typeof seq !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(z) ||
    !Number.isFinite(heading) ||
    !Number.isFinite(speed) ||
    !Number.isFinite(seq) ||
    seq <= 0
  ) {
    return null;
  }
  // Clamp to the playable disc rather than trusting a reported position.
  const distance = Math.hypot(x, z);
  const scale =
    distance > STAGE_PLAY_RADIUS && distance > 0
      ? STAGE_PLAY_RADIUS / distance
      : 1;
  const gesture = stageText(raw.gesture, 12);
  return {
    x: x * scale,
    z: z * scale,
    heading: Math.atan2(Math.sin(heading), Math.cos(heading)),
    speed: stageNumber(speed, 0, STAGE_MAX_SPEED, 0),
    seq: Math.floor(seq),
    gesture: STAGE_MOVES.has(gesture) ? gesture : undefined,
    gestureSeq:
      typeof raw.gestureSeq === "number" &&
      Number.isFinite(raw.gestureSeq)
        ? Math.max(0, Math.trunc(raw.gestureSeq))
        : undefined,
    ts: Date.now(),
  };
};

const normalizeStagePresence = (
  data: unknown,
): StageRoomPresencePayload | null => {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  const avatar =
    raw.avatar && typeof raw.avatar === "object"
      ? (raw.avatar as Record<string, unknown>)
      : {};
  const gesture = stageText(raw.gesture, 12);
  const mood = stageText(raw.mood, 12);
  const accessory = stageText(avatar.accessory, 16);
  return {
    artistName: stageText(raw.artistName, 40) || "ARTIST",
    avatar: {
      name: stageText(avatar.name, 24),
      suitColor: stageColor(avatar.suitColor, "#151b2c"),
      panelColor: stageColor(avatar.panelColor, "#222b45"),
      glowColor: stageColor(avatar.glowColor, "#2ba09c"),
      accentColor: stageColor(avatar.accentColor, "#ff4fd8"),
      visorColor: stageColor(avatar.visorColor, "#65f4ff"),
      height: stageNumber(avatar.height, 0.85, 1.15, 1),
      build: stageNumber(avatar.build, 0.85, 1.2, 1),
      aura: stageNumber(avatar.aura, 0, 1, 0.6),
      accessory: STAGE_ACCESSORIES.has(accessory) ? accessory : "antenna",
    },
    gesture: STAGE_MOVES.has(gesture) ? gesture : "wave",
    gestureSeq: Number.isFinite(Number(raw.gestureSeq))
      ? Math.max(0, Math.trunc(Number(raw.gestureSeq)))
      : undefined,
    mood: STAGE_MOODS.has(mood) ? mood : "groove",
    hosting: raw.hosting === true,
    nowPlaying: stageText(raw.nowPlaying, 60) || undefined,
    bpm: Number.isFinite(Number(raw.bpm))
      ? Math.round(stageNumber(raw.bpm, 30, 300, 120))
      : undefined,
    ts: Date.now(),
  };
};

export const setupSocketIO = (httpServer: HttpServer): Server => {
  const io = new Server(httpServer, {
    cors: {
      origin: [
        "https://smuvejeffpresents.com",
        "https://www.smuvejeffpresents.com",
        "https://localhost",
        "capacitor://localhost",
        "http://localhost:4200",
      ],
      methods: ["GET", "POST"],
    },
  });
  // Keep the module-level handle in sync so HTTP routes can emit to users.
  ioServer = io;
  // Fresh module-level party registry per server boot — re-invoking
  // setupSocketIO (tests) must never inherit stale lobbies from a prior run.
  parties.clear();
  challengeLobbyByChallengeId.clear();
  resolvedMatchLobbies.clear();

  const presence = new Map<
    string,
    { socketId: string; metadata: PresenceMeta }
  >();
  // Every live socket per user. A user may hold multiple sockets (social +
  // matchmaking), so presence must survive the loss of any ONE of them.
  const socketIdsByUser = new Map<string, Set<string>>();
  // Seats are per socket: one user may hold several live sockets (social +
  // matchmaking, or two tabs). Each room maps a userId to the set of that
  // user's sockets sitting in it, so one tab leaving cannot evict another.
  const roomSeats = new Map<string, Map<string, Set<string>>>();
  // The one room each live socket sits in. Relays read this, not the user
  // row, so each tab publishes only into its own room.
  const socketRooms = new Map<string, string>();
  // Which chat room each online user is currently in, so clients can render
  // room-scoped presence counts. Kept OUT of presence metadata because the
  // social and matchmaking clients both write metadata for the same userId
  // and the last write wins — a separate map cannot be clobbered by a
  // presence re-register.
  const userRooms = new Map<string, string>();
  // Who is standing on the stage in each live performance room. Kept beside
  // chat membership so the avatar layer is additive: a client that never
  // joins a stage room pays nothing for it.
  const stageRooms = new Map<
    string,
    Map<string, StageRoomPresencePayload>
  >();
  // Latest position per artist, kept beside the identity roster so a late
  // joiner sees where everyone is actually standing, not a default ring.
  const stagePoses = new Map<string, Map<string, StageRoomPosePayload>>();
  // Newest sequence per SOCKET, not per user: two tabs of one artist run
  // independent counters, so ordering one tab's packets against the other's
  // silently dropped every move from the tab with the lower count.
  const stagePoseSeqs = new Map<string, Map<string, number>>();
  // Server-owned room settings. The first artist in a room hosts it; the host
  // can lock the door, mute chat and remove artists. Audience sockets watch
  // without taking a spot on the floor.
  interface StageRoomSettings {
    hostId: string;
    locked: boolean;
    muted: Set<string>;
    audience: Set<string>;
  }
  const stageRoomSettings = new Map<string, StageRoomSettings>();
  /** In-flight database reads, so two joiners trigger only one restore. */
  const stageSettingsLoads = new Map<
    string,
    Promise<PersistedStageRoomSettings | null>
  >();
  const loadRoomSettingsOnce = (
    roomId: string,
  ): Promise<PersistedStageRoomSettings | null> => {
    const pending = stageSettingsLoads.get(roomId);
    if (pending) return pending;
    const load = loadStageRoomSettings(roomId)
      .catch((err) => {
        console.error("Stage room settings load error:", err);
        return null;
      })
      .finally(() => stageSettingsLoads.delete(roomId));
    stageSettingsLoads.set(roomId, load);
    return load;
  };
  /** Best-effort write-behind: a slow database must not stall a room. */
  const persistStageRoomSettings = (roomId: string): void => {
    const settings = stageRoomSettings.get(roomId);
    if (!settings) return;
    void saveStageRoomSettings({
      roomId,
      hostId: settings.hostId,
      locked: settings.locked,
      muted: [...settings.muted],
    }).catch((err) =>
      console.error("Stage room settings save error:", err),
    );
  };
  /**
   * Bring a room's rules back after a restart. The first entry since boot
   * reads the durable row; every later entry finds the in-memory copy.
   */
  const restoreStageRoomSettings = async (
    roomId: string,
  ): Promise<StageRoomSettings | undefined> => {
    const current = stageRoomSettings.get(roomId);
    if (current) return current;
    const restored = await loadRoomSettingsOnce(roomId);
    const raced = stageRoomSettings.get(roomId);
    if (raced) return raced;
    if (!restored) return undefined;
    const settings: StageRoomSettings = {
      hostId: restored.hostId,
      locked: restored.locked,
      muted: new Set(restored.muted),
      audience: new Set(),
    };
    stageRoomSettings.set(roomId, settings);
    return settings;
  };
  /** Sockets currently in each room's opt-in voice mesh. */
  const stageVoice = new Map<string, Set<string>>();
  const STAGE_ROOM_MAX_PERFORMERS = 24;
  const matchmakingQueues = new Map<string, QueueEntry[]>();
  // Split-screen peer registry lives at SERVER scope — a per-connection map
  // (the old bug) meant host and guest each saw their own private registry
  // and cross-device pairing never actually converged.
  const splitScreenPeers = new Map<
    string,
    {
      hostId: string;
      guestId: string;
      /** Most recent relayed snapshot, replayed to a late-joining partner. */
      lastSnapshot?: {
        level?: string;
        score?: number;
        position?: { x: number; y: number };
        turn?: "host" | "guest";
        ts?: number;
      } | null;
    }
  >();

  const getSender = (socket: {
    handshake: {
      auth?: Record<string, unknown>;
      headers?: Record<string, unknown>;
    };
  }): AuthUser | null => {
    try {
      const token =
        (socket.handshake.auth?.token as string | undefined) ||
        String(
          (socket.handshake.headers?.authorization as string | undefined) || "",
        ).split(" ")[1];
      if (!token) return null;
      // Algorithm pinned: a token must never be verified according to the
      // algorithm its own header claims.
      const payload = jwt.verify(token, JWT_SECRET, {
        algorithms: ["HS256"],
      }) as {
        userId?: unknown;
        role?: unknown;
      };
      if (!payload?.userId) return null;
      return {
        userId: Number(payload.userId),
        role: String(payload.role ?? "user"),
      };
    } catch {
      return null;
    }
  };

  /**
   * Current session version + role for an account, straight from the database.
   * Sockets authenticate once, so the handshake has to consult the account
   * rather than trusting a token that may predate a credential rotation.
   */
  const loadAccountState = async (
    userId: number,
  ): Promise<{ role: string; tokenVersion: number } | null> => {
    try {
      const user = await AppDataSource.getRepository<User>("User").findOne({
        where: { id: userId },
        select: { id: true, role: true, tokenVersion: true },
      });
      return user
        ? { role: user.role, tokenVersion: Number(user.tokenVersion ?? 0) }
        : null;
    } catch {
      return null;
    }
  };

  /** Unverified claim from the handshake token, including its `tv`. */
  const readSessionVersion = (socket: {
    handshake: {
      auth?: Record<string, unknown>;
      headers?: Record<string, unknown>;
    };
  }): number | null => {
    try {
      const token =
        (socket.handshake.auth?.token as string | undefined) ||
        String(
          (socket.handshake.headers?.authorization as string | undefined) || "",
        ).split(" ")[1];
      if (!token) return null;
      const payload = jwt.verify(token, JWT_SECRET, {
        algorithms: ["HS256"],
      }) as { tv?: unknown };
      return Number(payload?.tv ?? 0);
    } catch {
      return null;
    }
  };

  /**
   * Presence is personalized per recipient: blocks must hide both sides of a
   * pair, and a global broadcast cannot do that without leaking the account.
   * The block cache is shared and TTL-bounded, so this stays in-memory.
   */
  const broadcastOnlineUsers = async () => {
    const users = Array.from(presence.entries()).map(([userId, data]) => ({
      userId,
      ...data.metadata,
      online: true,
      currentRoom: userRooms.get(userId) ?? null,
    }));
    // Every authenticated socket, not just registered-presence users: a client
    // that has connected but not yet registered must still receive the roster.
    for (const recipientId of socketIdsByUser.keys()) {
      let visible: unknown[] = users;
      try {
        // Mutual: hides the account the recipient blocked AND the account
        // that blocked the recipient.
        visible = await filterBlocked(recipientId, users);
      } catch (err) {
        // A cache failure must not erase the roster for everyone.
        console.error("Presence block filtering failed:", err);
      }
      io.to(recipientId).emit("users_online", visible);
    }
  };
  refreshPresence = () => {
    void broadcastOnlineUsers();
  };

  /**
   * Authoritative lobby directory. The server owns party/lobby state, so
   * every create/join/leave/launch re-broadcasts the full list and clients
   * REPLACE their local accumulation (no client-side ghost lobbies).
   */
  const broadcastLobbyList = () => broadcastLobbyDirectory();

  const syncInbox = async (userId: string) => {
    try {
      await AppDataSource.createQueryBuilder()
        .update("game_challenges")
        // Property keys — TypeORM throws on column-name keys (e.g. updated_at)
        // for entity-backed updates.
        .set({ status: "expired", updatedAt: new Date() })
        .where(
          `status = 'pending' AND to_user_id = :userId AND created_at < (CURRENT_TIMESTAMP - INTERVAL '7 days')`,
          { userId },
        )
        .execute();
      const chalRows = await AppDataSource.createQueryBuilder()
        .select([
          `c.id as "id"`,
          `c.from_user_id as "fromUserId"`,
          `c.from_user_name as "fromUserName"`,
          `c.to_user_id as "toUserId"`,
          `c.game_id as "gameId"`,
          `c.game_title as "gameTitle"`,
          `c.message as "message"`,
          `c.status as "status"`,
          `EXTRACT(EPOCH FROM c.created_at)::bigint * 1000 as "timestamp"`,
        ])
        .from("game_challenges", "c")
        .where(
          `(c.to_user_id = :userId OR c.from_user_id = :userId) AND c.created_at > (CURRENT_TIMESTAMP - INTERVAL '7 days')`,
          { userId },
        )
        .orderBy("c.created_at", "DESC")
        .limit(50)
        .getRawMany();
      const challenges = chalRows.map((r) => ({
        id: Number(r.id),
        fromUserId: r.fromUserId,
        fromUserName: r.fromUserName,
        toUserId: r.toUserId,
        gameId: r.gameId,
        gameName: r.gameTitle || r.gameId,
        message: r.message,
        status: r.status,
        timestamp: Number(r.timestamp),
      }));
      io.to(userId).emit("challenge_inbox_sync", challenges);

      // A "friend went live" card is only useful while that room is up. Retire
      // the ones whose broadcast ended (or that sat unopened for a day) so the
      // inbox never offers WATCH on a dead stream. Kept separate from the sync
      // below: a failed prune must not cost the user their other notifications.
      try {
        await AppDataSource.createQueryBuilder()
          .update("notifications")
          .set({ isRead: true })
          .where(
            `user_id = :userId AND type = 'friend_live' AND is_read = false
             AND (created_at < (CURRENT_TIMESTAMP - INTERVAL '24 hours')
               OR NOT EXISTS (
                 SELECT 1 FROM live_streams s
                 WHERE s.share_token = notifications.payload->>'shareToken'
                   AND s.active = true
               ))`,
            { userId },
          )
          .execute();
      } catch (pruneErr) {
        console.error("Stale live alert prune failed:", pruneErr);
      }

      const notifRows = await AppDataSource.createQueryBuilder()
        .select([
          `n.id as "id"`,
          `n.type as "type"`,
          `n.title as "title"`,
          `n.body as "body"`,
          `n.payload as "payload"`,
          `n.is_read as "isRead"`,
          `EXTRACT(EPOCH FROM n.created_at)::bigint * 1000 as "timestamp"`,
        ])
        .from("notifications", "n")
        .where(
          `n.user_id = :userId
           AND (n.type <> 'friend_live' OR (
             n.created_at > (CURRENT_TIMESTAMP - INTERVAL '24 hours')
             AND EXISTS (
               SELECT 1 FROM live_streams s
               WHERE s.share_token = n.payload->>'shareToken'
                 AND s.active = true
             )
           ))`,
          { userId },
        )
        .orderBy("n.created_at", "DESC")
        .limit(30)
        .getRawMany();
      const notifications = notifRows.map((r) => ({
        id: Number(r.id),
        type: r.type,
        title: r.title,
        body: r.body,
        payload: r.payload ?? {},
        read: r.isRead,
        timestamp: Number(r.timestamp),
      }));
      io.to(userId).emit("notification_sync", notifications);
    } catch (err) {
      console.error("Auto-sync error on register_presence:", err);
    }
  };

  const getSenderMeta = (userId: string): PresenceMeta =>
    presence.get(userId)?.metadata || {};
  // Give the module-level directory/provisioning code access to names.
  resolvePresenceMeta = (userId: string) => getSenderMeta(userId);

  /**
   * Viewer redeem shared by authenticated and share-link guest sockets. The
   * REST route and this handler both key the dedupe on the same viewer id.
   */
  const registerLiveRedeem = (socket: Socket, userId: string): void => {
    socket.on(
      "live_stream_redeem",
      async (data: { token?: string; viewerId?: string } = {}) => {
        const { token, viewerId } = data;
        if (!token) {
          socket.emit("live_stream_failed", { error: "token required" });
          return;
        }
        if (isRateLimited(userId, "live_stream_redeem")) {
          socket.emit("live_stream_failed", {
            stage: "redeem",
            error: "rate limited",
          });
          return;
        }
        try {
          // Same per-viewer key as the REST redeem route. For a signed-in
          // viewer `userId` wins; a share-link guest supplies the stable local
          // id from the viewer that opened both paths.
          const resolved = await redeemViewerJoin(
            token,
            liveViewerKey(userId, viewerId),
          );
          // Read the host's split-screen / co-op lobby from the row and
          // bridge the viewer into the lobby in one tap.
          const stream = await findStreamByToken(token);
          if (stream) {
            const joined = {
              streamId: stream.id,
              viewerId: userId,
              viewerName: getSenderMeta(userId).artistName || userId,
              viewerJoins: resolved.viewerJoins,
            };
            // The elected host receives the join. Lobby members additionally
            // get it in the party room they actually occupy — `io.to(lobbyId)`
            // addressed a room nobody ever joins.
            for (const hostSocketId of hostSocketIdsFor(stream.id)) {
              io.to(hostSocketId).emit("live_stream_viewer_joined", joined);
            }
            if (stream.lobbyId) {
              io.to(getPartyRoom(stream.lobbyId)).emit(
                "live_stream_viewer_joined",
                joined,
              );
            }
          }
          socket.emit("live_stream_redeem_ok", resolved);
        } catch (err) {
          socket.emit("live_stream_failed", {
            stage: "redeem",
            error: (err as Error).message,
          });
        }
      },
    );
  };

  /**
   * Live-video signaling: host registration, viewer joins, camera ↔ screen
   * source announcements, and the SDP/ICE relay between the two proven roles.
   * Registered for signed-in sockets, and for share-link guest viewers — who
   * get exactly these handlers and nothing else.
   */
  const registerLiveSignaling = (socket: Socket, userId: string): void => {
    registerLiveRedeem(socket, userId);
    // ── Live-video signaling ──
    // The host registers its socket for its own stream; viewers register to
    // watch. SDP and ICE are relayed only between those two proven roles.
    socket.on(
      "live_stream_host_join",
      async (data: { token?: string } = {}) => {
        const token = typeof data?.token === "string" ? data.token : "";
        if (!token) return;
        if (isRateLimited(userId, "live_stream_host_join")) return;
        try {
          const stream = await findStreamByToken(token);
          if (
            !stream ||
            !stream.active ||
            String(stream.hostId) !== String(userId)
          ) {
            socket.emit("live_stream_watch_failed", {
              token,
              error: "not_host",
            });
            return;
          }
          socket.join(getLiveRoom(stream.id));
          // Single-host election: the newest registration wins. The old
          // socket may still be capturing and sending offers, so tell it to
          // stand down and drop its relay entry before it can answer a
          // viewer that now belongs to this host.
          const previousSocketId = primaryHosts.get(stream.id);
          if (previousSocketId && previousSocketId !== socket.id) {
            liveHosts.delete(previousSocketId);
            const previousSocket = io.sockets.sockets.get(previousSocketId);
            previousSocket?.leave(getLiveRoom(stream.id));
            previousSocket?.emit("live_stream_host_replaced", {
              streamId: stream.id,
              streamToken: token,
            });
          }
          primaryHosts.set(stream.id, socket.id);
          cancelHostDropGrace(stream.id);
          cancelPresenceHostEnd(String(userId));
          liveHosts.set(socket.id, {
            userId: String(userId),
            hostId: String(stream.hostId),
            streamId: stream.id,
            token,
          });
          // A host that arrives after viewers must still offer to them.
          liveViewers.forEach((viewer, viewerSocketId) => {
            if (viewer.streamId !== stream.id) return;
            socket.emit("live_stream_viewer_joined", {
              streamId: stream.id,
              streamToken: token,
              socketId: viewerSocketId,
              viewerId: viewer.userId,
            });
          });
        } catch {
          socket.emit("live_stream_watch_failed", {
            token,
            error: "unavailable",
          });
        }
      },
    );

    socket.on("live_stream_watch", async (data: { token?: string } = {}) => {
      const token = typeof data?.token === "string" ? data.token : "";
      if (!token) return;
      if (isRateLimited(userId, "live_stream_watch")) {
        socket.emit("live_stream_watch_failed", {
          token,
          error: "rate_limited",
        });
        return;
      }
      try {
        const row = await resolveViewerJoin(token);
        const streamId = Number(row.id);
        const room = io.sockets.adapter.rooms.get(getLiveRoom(streamId));
        const alreadyWatching =
          liveViewers.get(socket.id)?.streamId === streamId;
        if (!alreadyWatching && (room?.size ?? 0) >= LIVE_MAX_VIEWERS + 1) {
          socket.emit("live_stream_watch_failed", {
            token,
            error: "stream_full",
          });
          return;
        }
        socket.join(getLiveRoom(streamId));
        liveViewers.set(socket.id, {
          userId: String(userId),
          hostId: String(row.hostId),
          streamId,
          token,
        });
        socket.emit("live_stream_watch_ok", {
          streamId,
          streamToken: token,
          hostId: row.hostId,
          hostDisplayName: row.hostDisplayName,
          platform: row.platform,
          // Late joiners start on the picture that is actually live.
          ...(liveSources.get(streamId) ?? {}),
        });
        // The elected host creates one peer connection per viewer socket.
        for (const hostSocketId of hostSocketIdsFor(streamId)) {
          io.to(hostSocketId).emit("live_stream_viewer_joined", {
            streamId,
            streamToken: token,
            socketId: socket.id,
            viewerId: String(userId),
            viewerName: getSenderMeta(userId).artistName || undefined,
          });
        }
      } catch (err) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        socket.emit("live_stream_watch_failed", {
          token,
          error: statusCode === 410 ? "ended" : "unavailable",
        });
      }
    });

    socket.on("live_stream_unwatch", () => {
      const viewer = liveViewers.get(socket.id);
      if (!viewer) return;
      liveViewers.delete(socket.id);
      socket.leave(getLiveRoom(viewer.streamId));
      for (const hostSocketId of hostSocketIdsFor(viewer.streamId)) {
        io.to(hostSocketId).emit("live_stream_viewer_left", {
          streamId: viewer.streamId,
          socketId: socket.id,
        });
      }
    });

    // The host switched camera/screen (or toggled game-only audio): tell
    // every watcher in the live room so viewers can follow the display and
    // reveal the game mix slider. Token-checked like the WebRTC relay.
    socket.on(
      "live_stream_source",
      (
        data: {
          token?: string;
          videoSource?: unknown;
          screenAudioOnly?: unknown;
        } = {},
      ) => {
        const host = liveHosts.get(socket.id);
        if (!host) return;
        if (data?.token !== host.token) return;
        if (isRateLimited(userId, "live_stream_source")) return;
        const videoSource =
          data?.videoSource === "screen" ? "screen" : "camera";
        const screenAudioOnly = data?.screenAudioOnly === true;
        liveSources.set(host.streamId, { videoSource, screenAudioOnly });
        socket.to(getLiveRoom(host.streamId)).emit(
          "live_stream_source_changed",
          {
            streamId: host.streamId,
            streamToken: host.token,
            videoSource,
            screenAudioOnly,
          },
        );
      },
    );

    // Real live-room chat: the host and every proven viewer can talk without
    // leaving the player. Messages are ephemeral and scoped to the stream room.
    socket.on(
      "live_stream_chat",
      (data: { message?: unknown } = {}) => {
        const role = liveHosts.get(socket.id) ?? liveViewers.get(socket.id);
        if (!role) return;
        const message = normalizeChatMessage(data?.message);
        if (!message) return;
        if (isRateLimited(userId, "live_stream_chat")) return;
        io.to(getLiveRoom(role.streamId)).emit("live_stream_chat_message", {
          id: randomUUID(),
          streamId: role.streamId,
          fromUserId: role.userId,
          fromUserName: getSenderMeta(role.userId).artistName || role.userId,
          message,
          timestamp: Date.now(),
        });
      },
    );

    socket.on("live_stream_host_leave", () => {
      const host = liveHosts.get(socket.id);
      if (!host) return;
      liveHosts.delete(socket.id);
      socket.leave(getLiveRoom(host.streamId));
      // A second socket for the same user is still serving the stream: the
      // departing tab was only a helper, so keep the room and row alive.
      const remaining = hostSocketsFor(host.streamId);
      if (remaining.length > 0) {
        if (primaryHosts.get(host.streamId) === socket.id) {
          primaryHosts.set(host.streamId, remaining[0]);
        }
        return;
      }
      primaryHosts.delete(host.streamId);
      liveSources.delete(host.streamId);
      cancelHostDropGrace(host.streamId);
      socket.to(getLiveRoom(host.streamId)).emit("live_stream_ended", {
        streamId: host.streamId,
      });
    });

    socket.on(
      "live_webrtc_offer",
      (data: { token?: string; toSocketId?: string; sdp?: unknown } = {}) => {
        const host = liveHosts.get(socket.id);
        if (!host) return;
        if (data?.token !== host.token) return;
        const target =
          typeof data?.toSocketId === "string" ? data.toSocketId : "";
        const sdp = parseRelaySdp(data?.sdp, "offer");
        if (!target || !sdp) return;
        if (isRateLimited(userId, "live_webrtc")) return;
        if (liveViewers.get(target)?.streamId !== host.streamId) return;
        io.to(target).emit("live_webrtc_offer", {
          streamId: host.streamId,
          streamToken: host.token,
          fromSocketId: socket.id,
          sdp,
        });
      },
    );

    socket.on(
      "live_webrtc_answer",
      (data: { token?: string; sdp?: unknown } = {}) => {
        const viewer = liveViewers.get(socket.id);
        if (!viewer) return;
        if (data?.token !== viewer.token) return;
        const sdp = parseRelaySdp(data?.sdp, "answer");
        if (!sdp) return;
        if (isRateLimited(userId, "live_webrtc")) return;
        for (const hostSocketId of hostSocketsFor(viewer.streamId)) {
          io.to(hostSocketId).emit("live_webrtc_answer", {
            streamId: viewer.streamId,
            streamToken: viewer.token,
            fromSocketId: socket.id,
            sdp,
          });
        }
      },
    );

    socket.on(
      "live_webrtc_ice",
      (data: { token?: string; toSocketId?: string; candidate?: unknown } = {}) => {
        if (isRateLimited(userId, "live_webrtc")) return;
        const candidate = parseRelayCandidate(data?.candidate);
        if (!candidate) return;

        // Host → viewer (requires an explicit, still-registered viewer).
        const host = liveHosts.get(socket.id);
        if (host) {
          if (data?.token !== host.token) return;
          const target =
            typeof data?.toSocketId === "string" ? data.toSocketId : "";
          if (!target || liveViewers.get(target)?.streamId !== host.streamId) {
            return;
          }
          io.to(target).emit("live_webrtc_ice", {
            streamId: host.streamId,
            streamToken: host.token,
            fromSocketId: socket.id,
            candidate,
          });
          return;
        }

        // Viewer → host.
        const viewer = liveViewers.get(socket.id);
        if (!viewer) return;
        if (data?.token !== viewer.token) return;
        for (const hostSocketId of hostSocketsFor(viewer.streamId)) {
          io.to(hostSocketId).emit("live_webrtc_ice", {
            streamId: viewer.streamId,
            streamToken: viewer.token,
            fromSocketId: socket.id,
            candidate,
          });
        }
      },
    );

    socket.on(
      "live_stream_feed_unavailable",
      (data: { token?: string; toSocketId?: string; reason?: string } = {}) => {
        const host = liveHosts.get(socket.id);
        if (!host || data?.token !== host.token) return;
        const target =
          typeof data?.toSocketId === "string" ? data.toSocketId : "";
        if (!target || liveViewers.get(target)?.streamId !== host.streamId) {
          return;
        }
        io.to(target).emit("live_stream_feed_unavailable", {
          streamId: host.streamId,
          streamToken: host.token,
          reason:
            typeof data?.reason === "string"
              ? data.reason.slice(0, 120)
              : undefined,
        });
      },
    );
  };

  // Authenticate the handshake in middleware so an unauthenticated or
  // garbage-token client is rejected with `connect_error` instead of
  // briefly connecting and then being disconnected from the connection
  // handler. The verified identity is stashed on the socket for reuse.
  io.use(async (socket, next) => {
    const user = getSender(socket);
    if (!user) {
      // A share-link viewer usually has no account. Let a live share token
      // stand in for one: the socket is admitted as a guest and is wired to
      // the live signaling handlers only (see the connection handler).
      const liveToken =
        typeof socket.handshake.auth?.liveToken === "string"
          ? socket.handshake.auth.liveToken
          : "";
      if (liveToken) {
        try {
          const stream = await findStreamByToken(liveToken);
          if (stream?.active) {
            (socket as unknown as { liveGuestToken?: string }).liveGuestToken =
              liveToken;
            next();
            return;
          }
        } catch {
          /* fall through to the normal rejection */
        }
      }
      next(new Error("unauthorized"));
      return;
    }

    // A token that is still cryptographically valid can still belong to a
    // session the account has since revoked (password reset / rotation).
    const account = await loadAccountState(user.userId);
    if (!account || readSessionVersion(socket) !== account.tokenVersion) {
      next(new Error("session revoked"));
      return;
    }

    (socket as unknown as { authUser?: AuthUser }).authUser = {
      userId: user.userId,
      role: account.role,
    };
    next();
  });

  io.on("connection", (socket) => {
    // Share-link guests verified by their live token in the handshake: they
    // can join a stream room and answer the host's offer, and that is all.
    if ((socket as unknown as { liveGuestToken?: string }).liveGuestToken) {
      registerLiveSignaling(socket, `guest:${socket.id}`);
      socket.on("disconnecting", () => {
        const viewer = liveViewers.get(socket.id);
        if (!viewer) return;
        liveViewers.delete(socket.id);
        socket
          .to(getLiveRoom(viewer.streamId))
          .emit("live_stream_viewer_left", {
            streamId: viewer.streamId,
            socketId: socket.id,
          });
      });
      socket.on("disconnect", () => {
        liveViewers.delete(socket.id);
        rateBuckets.delete(`guest:${socket.id}`);
      });
      return;
    }
    const user = (socket as unknown as { authUser?: AuthUser }).authUser;
    if (!user) {
      socket.disconnect();
      return;
    }
    const userId = String(user.userId);
    socket.join(userId);
    const userSockets = socketIdsByUser.get(userId) ?? new Set<string>();
    userSockets.add(socket.id);
    socketIdsByUser.set(userId, userSockets);
    // Give every fresh client the authoritative lobby directory immediately
    // so discovery never depends on receiving a future mutation event.
    broadcastLobbyList();

    // ── Presence ──
    socket.on(
      "register_presence",
      (data: { metadata?: PresenceMeta; replace?: boolean } = {}) => {
        // A user can hold more than one socket (social hub + matchmaking).
        // Replacing metadata wholesale let the second socket wipe the live
        // identity the first one published, so merge by default. Incognito
        // explicitly replaces to drop the profile fields it must hide.
        const previous = presence.get(userId)?.metadata ?? {};
        presence.set(userId, {
          socketId: socket.id,
          metadata: data.replace
            ? data.metadata || {}
            : { ...previous, ...(data.metadata || {}) },
        });
        void broadcastOnlineUsers();
        void syncInbox(userId);
      },
    );

    socket.on("update_status", (data: { metadata?: PresenceMeta } = {}) => {
      const metadata = data.metadata || {};
      const current = presence.get(userId);
      if (current) {
        current.metadata = { ...current.metadata, ...metadata };
      } else {
        // A Go Live that lands before register_presence (fresh login, right
        // after a reconnect) used to be dropped, leaving the host online but
        // undiscoverable as live. Presence is cheap; create the row instead.
        presence.set(userId, { socketId: socket.id, metadata });
      }
      void broadcastOnlineUsers();
    });

    // ── Rooms ──
    /** The public state of one room, or null when the room has no seats. */
    const stageRoomStateFor = (roomId: string) => {
      const settings = stageRoomSettings.get(roomId);
      const seats = roomSeats.get(roomId);
      if (!settings || !seats) return null;
      let audience = 0;
      for (const socketId of settings.audience) {
        if (socketRooms.get(socketId) === roomId) audience += 1;
      }
      return {
        roomId,
        hostId: settings.hostId,
        locked: settings.locked,
        muted: [...settings.muted],
        audience,
      };
    };

    const broadcastStageRoomState = (roomId: string): void => {
      const state = stageRoomStateFor(roomId);
      if (state) io.to(roomId).emit("stage_room_state", state);
    };

    /** Voice sockets still seated in this room. */
    const stageVoiceSocketsIn = (roomId: string): string[] => {
      const set = stageVoice.get(roomId);
      if (!set) return [];
      return [...set].filter((id) => socketRooms.get(id) === roomId);
    };

    /** Drop one socket from the voice mesh and tell its peers. */
    const leaveStageVoice = (socketId: string): void => {
      for (const [roomId, set] of stageVoice) {
        if (!set.delete(socketId)) continue;
        if (set.size === 0) stageVoice.delete(roomId);
        for (const peerId of set) {
          io.to(peerId).emit("stage_voice_peer_left", { socketId });
        }
      }
    };

    /** Drop an audience mark left by a socket that is no longer in the room. */
    const pruneStageAudience = (socketId: string): void => {
      for (const [roomId, settings] of stageRoomSettings) {
        if (settings.audience.delete(socketId)) {
          broadcastStageRoomState(roomId);
        }
      }
    };

    /**
     * Keep room settings honest after seats change: forget audience sockets
     * that left, hand the host role on when the host left, and delete the
     * room's settings once nobody is seated.
     */
    const pruneStageRoomSettings = (roomId: string): void => {
      const settings = stageRoomSettings.get(roomId);
      if (!settings) return;
      const seats = roomSeats.get(roomId);
      if (!seats || seats.size === 0) {
        stageRoomSettings.delete(roomId);
        stageVoice.delete(roomId);
        return;
      }
      for (const id of [...settings.audience]) {
        if (socketRooms.get(id) !== roomId) settings.audience.delete(id);
      }
      if (!seats.has(settings.hostId)) {
        const nextHost = seats.keys().next().value;
        if (nextHost) {
          settings.hostId = String(nextHost);
          persistStageRoomSettings(roomId);
        }
      }
    };

    /**
     * Give up one socket's seat. The roster row, stored pose and "left" cue
     * go only when this user's last socket leaves that room, so a second tab
     * of the same artist stays on stage.
     *
     * `ownerId` defaults to this socket's user; the host-remove path passes the
     * removed artist's id so the acting host's roster is not touched.
     */
    const leaveRoomSeat = (
      seat: { id: string; leave: (roomId: string) => void },
      roomId: string,
      ownerId: string = userId,
    ) => {
      stageRoomSettings.get(roomId)?.audience.delete(seat.id);
      leaveStageVoice(seat.id);
      if (socketRooms.get(seat.id) === roomId) socketRooms.delete(seat.id);
      seat.leave(roomId);
      const seqs = stagePoseSeqs.get(roomId);
      if (seqs?.delete(seat.id) && seqs.size === 0) stagePoseSeqs.delete(roomId);
      const seats = roomSeats.get(roomId);
      const userSeats = seats?.get(ownerId);
      if (!userSeats?.has(seat.id)) return; // This socket held no seat here.
      userSeats.delete(seat.id);
      if (userSeats.size > 0) {
        // Another tab of this artist still holds a seat in the room.
        pruneStageRoomSettings(roomId);
        broadcastStageRoomState(roomId);
        return;
      }
      seats!.delete(ownerId);
      if (seats!.size === 0) roomSeats.delete(roomId);
      const roster = stageRooms.get(roomId);
      if (roster?.delete(ownerId) && roster.size === 0) {
        stageRooms.delete(roomId);
      }
      const poses = stagePoses.get(roomId);
      if (poses?.delete(ownerId) && poses.size === 0) {
        stagePoses.delete(roomId);
      }
      // The room row and pose are gone, so tell peers even when this artist
      // never published an identity (a mover-only client still leaves a gap).
      io.to(roomId).emit("stage_room_presence", { userId: ownerId, left: true });
      pruneStageRoomSettings(roomId);
      broadcastStageRoomState(roomId);
      // Point the online row at whatever room this user still sits in.
      let remainingRoom: string | undefined;
      for (const [otherRoomId, otherSeats] of roomSeats) {
        if (otherSeats.has(ownerId)) {
          remainingRoom = otherRoomId;
          break;
        }
      }
      if (remainingRoom) userRooms.set(ownerId, remainingRoom);
      else userRooms.delete(ownerId);
    };

    socket.on("join_room", async (roomId: string) => {
      if (!validSocketId(roomId)) return;
      // A socket holds one seat at a time. Leave only the seat THIS socket
      // holds — another tab of the same artist keeps its own room and row.
      const currentRoom = socketRooms.get(socket.id);
      if (currentRoom && currentRoom !== roomId) {
        leaveRoomSeat(socket, currentRoom);
      }
      const existingSeats = roomSeats.get(roomId);
      const userHasSeat = Boolean(existingSeats?.get(userId)?.size);
      let settings = stageRoomSettings.get(roomId);
      if (!settings) {
        // First entry since boot: restore the saved host, lock and mutes
        // before the door check, so a restart does not reopen a locked room.
        settings = await restoreStageRoomSettings(roomId);
      }
      if (!userHasSeat && settings) {
        // A locked room is closed to everyone except its host. A re-join by
        // an artist already seated (second tab, reconnect) always passes.
        if (settings.locked && settings.hostId !== userId) {
          socket.emit("stage_room_denied", { roomId, reason: "locked" });
          return;
        }
        const performers =
          stageRooms.get(roomId)?.size ?? existingSeats?.size ?? 0;
        if (performers >= STAGE_ROOM_MAX_PERFORMERS) {
          socket.emit("stage_room_denied", { roomId, reason: "full" });
          return;
        }
      }
      let seats = roomSeats.get(roomId);
      if (!seats) {
        seats = new Map();
        roomSeats.set(roomId, seats);
      }
      let userSeats = seats.get(userId);
      if (!userSeats) {
        userSeats = new Set();
        seats.set(userId, userSeats);
      }
      userSeats.add(socket.id);
      socketRooms.set(socket.id, roomId);
      socket.join(roomId);
      // The first artist in a room hosts it. Settings outlive any one tab and
      // survive a restart through the database.
      if (!stageRoomSettings.has(roomId)) {
        stageRoomSettings.set(roomId, {
          hostId: userId,
          locked: false,
          muted: new Set(),
          audience: new Set(),
        });
        persistStageRoomSettings(roomId);
      }
      // Publish room-scoped presence so other clients can count rivals in
      // this room.
      userRooms.set(userId, roomId);
      // Replay the stage roster to the joiner so peers already performing
      // appear immediately instead of waiting for their next heartbeat.
      const stageRoster = stageRooms.get(roomId);
      if (stageRoster) {
        for (const [peerId, payload] of stageRoster) {
          if (peerId === userId) continue;
          socket.emit("stage_room_presence", { ...payload, userId: peerId });
        }
      }
      const stagePositions = stagePoses.get(roomId);
      if (stagePositions) {
        for (const [peerId, pose] of stagePositions) {
          if (peerId === userId) continue;
          socket.emit("stage_room_pose", { ...pose, userId: peerId });
        }
      }
      const roomState = stageRoomStateFor(roomId);
      if (roomState) socket.emit("stage_room_state", roomState);
      broadcastStageRoomState(roomId);
      void broadcastOnlineUsers();
      // Deliver persisted history to the joining client only.
      try {
        const history = await listRoomMessages(roomId, 50);
        io.to(userId).emit("room_history", { roomId, messages: history });
      } catch (err) {
        console.error("Room history load error:", err);
      }
    });

    socket.on(
      "request_room_history",
      async (data: { roomId?: string } = {}) => {
        const { roomId } = data;
        if (!validSocketId(roomId)) return;
        try {
          const history = await listRoomMessages(roomId, 50);
          io.to(userId).emit("room_history", { roomId, messages: history });
        } catch (err) {
          console.error("Room history load error:", err);
        }
      },
    );

    socket.on(
      "send_room_message",
      async (
        data: { roomId?: string; message?: string; fromUserName?: string } = {},
      ) => {
        const { roomId, fromUserName } = data;
        const message = normalizeChatMessage(data.message);
        if (!validSocketId(roomId) || !message) return;
        if (isRateLimited(userId, "send_room_message")) return;
        const members = roomSeats.get(roomId);
        if (!members?.get(userId)?.has(socket.id)) return;
        // A host-muted artist is silent in this room, with no echo to confirm
        // the drop (the same rule the blocklist follows).
        if (stageRoomSettings.get(roomId)?.muted.has(userId)) return;
        try {
          const saved = await persistRoomMessage({
            roomId,
            userId,
            userName:
              typeof fromUserName === "string"
                ? fromUserName.slice(0, 80)
                : undefined,
            message,
          });
          io.to(roomId).emit("room_message", {
            id: saved.id,
            roomId,
            fromUserId: userId,
            fromUserName: saved.userName,
            message: saved.message,
            timestamp: saved.timestamp,
          });
        } catch (err) {
          console.error("Room message persist error:", err);
        }
      },
    );

    // ── Live performance stage presence ──
    // Relayed to the rest of the room only. The server owns room membership,
    // so a client cannot publish into a room it has not joined.
    socket.on(
      "stage_room_presence",
      (
        data: unknown = {},
        ack?: (result: { deliverable: boolean; reason?: string }) => void,
      ) => {
        const roomId = socketRooms.get(socket.id);
        if (!roomId) {
          // A stray leave clears membership while the client still believes it
          // is in the room. Answer, so the client can re-join instead of
          // heartbeating into a void and being erased from every peer roster.
          ack?.({ deliverable: false, reason: "not-in-room" });
          return;
        }
        if (stageRoomSettings.get(roomId)?.audience.has(socket.id)) {
          // An audience tab still receives the room, but never publishes a
          // performer identity into it.
          ack?.({ deliverable: false, reason: "audience" });
          return;
        }
        // Budget per socket, not per user: two tabs of one artist must not
        // spend one shared allowance.
        if (isRateLimited(`${userId}:${socket.id}`, "stage_room_presence")) {
          ack?.({ deliverable: false, reason: "rate-limited" });
          return;
        }
        const payload = normalizeStagePresence(data);
        if (!payload) {
          ack?.({ deliverable: false, reason: "invalid" });
          return;
        }
        const roster = stageRooms.get(roomId) ?? new Map();
        stageRooms.set(roomId, roster);
        roster.set(userId, payload);
        socket.to(roomId).emit("stage_room_presence", { ...payload, userId });
        ack?.({ deliverable: true });
      },
    );

    // Positions are a separate, faster relay so identity heartbeats stay cheap.
    // Reordered or replayed packets are dropped against this socket's own
    // sequence. The stored pose stays per artist (the newest arrival), so a
    // late joiner still sees one position per performer, never two.
    socket.on("stage_room_pose", (data: unknown = {}) => {
      const roomId = socketRooms.get(socket.id);
      if (!roomId) return;
      if (stageRoomSettings.get(roomId)?.audience.has(socket.id)) return;
      // Per socket: tab A and tab B of one artist each keep their own budget.
      if (isRateLimited(`${userId}:${socket.id}`, "stage_room_pose")) return;
      const payload = normalizeStagePose(data);
      if (!payload) return;
      let seqs = stagePoseSeqs.get(roomId);
      if (!seqs) {
        seqs = new Map();
        stagePoseSeqs.set(roomId, seqs);
      }
      const previousSeq = seqs.get(socket.id);
      if (previousSeq !== undefined && payload.seq <= previousSeq) return;
      seqs.set(socket.id, payload.seq);
      const poses = stagePoses.get(roomId) ?? new Map();
      stagePoses.set(roomId, poses);
      poses.set(userId, payload);
      // The socket id travels with the pose so observers can order packets per
      // sending socket. One artist can have two tabs open, each with its own
      // sequence, and a lower number from the slower tab is still news.
      socket.to(roomId).emit("stage_room_pose", {
        ...payload,
        userId,
        socketId: socket.id,
      });
    });

    socket.on("stage_room_leave", () => {
      const roomId = socketRooms.get(socket.id);
      if (!roomId) return;
      leaveRoomSeat(socket, roomId);
      void broadcastOnlineUsers();
    });

    // ── Room directory, settings and clock ──
    /** Public room list plus the sender's own room settings. */
    socket.on(
      "stage_room_info",
      (
        _data: unknown = {},
        ack?: (result: { rooms?: unknown[]; room?: unknown }) => void,
      ) => {
        if (isRateLimited(userId, "stage_room_info")) {
          ack?.({ rooms: [] });
          return;
        }
        const rooms = [...roomSeats.entries()]
          .map(([roomId, seats]) => {
            const settings = stageRoomSettings.get(roomId);
            return {
              roomId,
              artists: stageRooms.get(roomId)?.size ?? seats.size,
              audience: settings?.audience.size ?? 0,
              locked: settings?.locked === true,
            };
          })
          .sort((a, b) => b.artists - a.artists)
          .slice(0, 50);
        const senderRoom = socketRooms.get(socket.id);
        ack?.({
          rooms,
          room: senderRoom ? stageRoomStateFor(senderRoom) : null,
        });
      },
    );

    /** One round-trip clock sample; every tab uses it to share a beat. */
    socket.on(
      "stage_room_clock",
      (
        data: { t0?: unknown } = {},
        ack?: (result: { t0: unknown; t1: number }) => void,
      ) => {
        const t1 = Date.now();
        const t0 = typeof data?.t0 === "number" ? data.t0 : null;
        // A limited sample still answers: the client needs the server clock
        // more than it needs the packet to be accounted for.
        if (!isRateLimited(`${userId}:${socket.id}`, "stage_room_clock")) {
          ack?.({ t0, t1 });
          return;
        }
        ack?.({ t0, t1 });
      },
    );

    /** Lock the door (host only). Seated artists and the host still enter. */
    socket.on(
      "stage_room_lock",
      (
        data: { locked?: unknown } = {},
        ack?: (result: { ok: boolean; reason?: string }) => void,
      ) => {
        const roomId = socketRooms.get(socket.id);
        const settings = roomId ? stageRoomSettings.get(roomId) : undefined;
        if (!roomId || !settings) {
          ack?.({ ok: false, reason: "not-in-room" });
          return;
        }
        if (settings.hostId !== userId) {
          ack?.({ ok: false, reason: "not-host" });
          return;
        }
        settings.locked = data?.locked === true;
        persistStageRoomSettings(roomId);
        broadcastStageRoomState(roomId);
        ack?.({ ok: true });
      },
    );

    /** Mute or unmute one artist's chat (host only). */
    socket.on(
      "stage_room_mute",
      (
        data: { userId?: unknown; muted?: unknown } = {},
        ack?: (result: { ok: boolean; reason?: string }) => void,
      ) => {
        const roomId = socketRooms.get(socket.id);
        const settings = roomId ? stageRoomSettings.get(roomId) : undefined;
        const target = typeof data?.userId === "string" ? data.userId : "";
        if (!roomId || !settings) {
          ack?.({ ok: false, reason: "not-in-room" });
          return;
        }
        if (settings.hostId !== userId) {
          ack?.({ ok: false, reason: "not-host" });
          return;
        }
        if (!target || target === userId || !roomSeats.get(roomId)?.has(target)) {
          ack?.({ ok: false, reason: "invalid-target" });
          return;
        }
        const muted = data?.muted === true;
        if (muted) settings.muted.add(target);
        else settings.muted.delete(target);
        persistStageRoomSettings(roomId);
        for (const targetSocketId of roomSeats.get(roomId)?.get(target) ?? []) {
          io.to(targetSocketId).emit("stage_room_muted", {
            roomId,
            muted,
          });
        }
        broadcastStageRoomState(roomId);
        ack?.({ ok: true });
      },
    );

    /** Remove one artist from the room (host only). */
    socket.on(
      "stage_room_remove",
      (
        data: { userId?: unknown } = {},
        ack?: (result: { ok: boolean; reason?: string }) => void,
      ) => {
        const roomId = socketRooms.get(socket.id);
        const settings = roomId ? stageRoomSettings.get(roomId) : undefined;
        const target = typeof data?.userId === "string" ? data.userId : "";
        if (!roomId || !settings) {
          ack?.({ ok: false, reason: "not-in-room" });
          return;
        }
        if (settings.hostId !== userId) {
          ack?.({ ok: false, reason: "not-host" });
          return;
        }
        if (!target || target === userId || !roomSeats.get(roomId)?.has(target)) {
          ack?.({ ok: false, reason: "invalid-target" });
          return;
        }
        const targetSeats = [...(roomSeats.get(roomId)?.get(target) ?? [])];
        for (const targetSocketId of targetSeats) {
          io.to(targetSocketId).emit("stage_room_removed", { roomId });
          const targetSocket = io.sockets.sockets.get(targetSocketId);
          if (targetSocket) leaveRoomSeat(targetSocket, roomId, target);
        }
        ack?.({ ok: true });
      },
    );

    /** Watch without performing, or step back onto the floor. */
    socket.on(
      "stage_room_mode",
      (
        data: { audience?: unknown } = {},
        ack?: (result: { ok: boolean; audience?: boolean }) => void,
      ) => {
        const roomId = socketRooms.get(socket.id);
        const settings = roomId ? stageRoomSettings.get(roomId) : undefined;
        if (!roomId || !settings) {
          ack?.({ ok: false });
          return;
        }
        const audience = data?.audience === true;
        if (audience) {
          settings.audience.add(socket.id);
          // No other tab of this artist performs? Then the row leaves the
          // floor, and peers are told exactly as they would be on a leave.
          const stillPerforming = [
            ...(roomSeats.get(roomId)?.get(userId) ?? []),
          ].some((id) => !settings.audience.has(id));
          if (!stillPerforming) {
            stageRooms.get(roomId)?.delete(userId);
            stagePoses.get(roomId)?.delete(userId);
            stagePoseSeqs.get(roomId)?.delete(socket.id);
            io.to(roomId).emit("stage_room_presence", {
              userId,
              left: true,
            });
          }
        } else {
          settings.audience.delete(socket.id);
        }
        broadcastStageRoomState(roomId);
        ack?.({ ok: true, audience });
      },
    );

    // ── Room voice (signaling only; media stays peer to peer) ──
    socket.on(
      "stage_voice_join",
      (
        _data: unknown = {},
        ack?: (result: {
          ok: boolean;
          socketId?: string;
          peers?: string[];
          reason?: string;
        }) => void,
      ) => {
        const roomId = socketRooms.get(socket.id);
        if (!roomId) {
          ack?.({ ok: false, reason: "not-in-room" });
          return;
        }
        let voiceSet = stageVoice.get(roomId);
        if (!voiceSet) {
          voiceSet = new Set();
          stageVoice.set(roomId, voiceSet);
        }
        const alreadyIn = voiceSet.has(socket.id);
        const peers = stageVoiceSocketsIn(roomId).filter(
          (id) => id !== socket.id,
        );
        voiceSet.add(socket.id);
        if (!alreadyIn) {
          for (const peerId of peers) {
            io.to(peerId).emit("stage_voice_peer_joined", {
              socketId: socket.id,
              userId,
            });
          }
        }
        ack?.({ ok: true, socketId: socket.id, peers });
      },
    );

    socket.on("stage_voice_leave", () => {
      const roomId = socketRooms.get(socket.id);
      if (!roomId) return;
      const voiceSet = stageVoice.get(roomId);
      if (!voiceSet?.delete(socket.id)) return;
      if (voiceSet.size === 0) stageVoice.delete(roomId);
      for (const peerId of voiceSet) {
        io.to(peerId).emit("stage_voice_peer_left", { socketId: socket.id });
      }
    });

    socket.on(
      "stage_voice_signal",
      (data: { toSocketId?: unknown; signal?: unknown } = {}) => {
        const roomId = socketRooms.get(socket.id);
        if (!roomId) return;
        const target =
          typeof data?.toSocketId === "string" ? data.toSocketId : "";
        const voiceSet = stageVoice.get(roomId);
        if (!voiceSet?.has(socket.id)) return;
        if (!target || target === socket.id || !voiceSet.has(target)) return;
        if (socketRooms.get(target) !== roomId) return;
        if (isRateLimited(`${userId}:${socket.id}`, "stage_voice_signal")) {
          return;
        }
        // A signaling payload is an SDP or an ICE candidate; anything larger
        // is not a real one and must not be relayed.
        let size = 0;
        try {
          size = JSON.stringify(data.signal ?? null)?.length ?? 0;
        } catch {
          return;
        }
        if (size > 64_000) return;
        io.to(target).emit("stage_voice_signal", {
          fromSocketId: socket.id,
          signal: data.signal,
        });
      },
    );

    // ── Private messages ──
    socket.on(
      "send_message",
      async (data: { toUserId?: string; message?: string } = {}) => {
        const { toUserId } = data;
        const message = normalizeChatMessage(data.message);
        if (!validSocketId(toUserId) || !message) return;
        if (isRateLimited(userId, "send_message")) return;
        // Mutual blocklist: a block in either direction silently drops DMs
        // (no error echo — never reveal block state to the sender).
        if (await isEitherBlocked(userId, toUserId)) return;
        try {
          await persistMessage({ fromUserId: userId, toUserId, message });
          const payload = {
            fromUserId: userId,
            toUserId,
            message,
            timestamp: Date.now(),
          };
          io.to(toUserId).emit("private_message", payload);
          io.to(userId).emit("private_message", payload);
        } catch (err) {
          console.error("DM Error:", err);
        }
      },
    );

    socket.on(
      "typing",
      async (data: { toUserId?: string; isTyping?: boolean } = {}) => {
        const { toUserId, isTyping } = data;
        if (!validSocketId(toUserId)) return;
        if (isRateLimited(userId, "typing")) return;
        if (await isEitherBlocked(userId, toUserId)) return;
        io.to(toUserId).emit("user_typing", {
          fromUserId: userId,
          isTyping: !!isTyping,
        });
      },
    );

    // ── Challenges (persisted) ──
    socket.on(
      "challenge_player",
      async (
        data: {
          toUserId?: string;
          gameId?: string;
          message?: string;
          gameName?: string;
        } = {},
        acknowledge?: (result: {
          ok: boolean;
          error?: string;
          challenge?: unknown;
        }) => void,
      ) => {
        const respond = (result: {
          ok: boolean;
          error?: string;
          challenge?: unknown;
        }) => {
          if (typeof acknowledge === "function") acknowledge(result);
        };
        const { toUserId, gameId, message, gameName } = data;
        if (!validSocketId(toUserId) || !validSocketId(gameId)) {
          const error = "A valid recipient and game are required";
          socket.emit("challenge_error", {
            code: "invalid_request",
            message: error,
          });
          respond({ ok: false, error });
          return;
        }
        if (toUserId === userId) {
          const error = "You cannot challenge yourself";
          socket.emit("challenge_error", {
            code: "self_challenge",
            message: error,
          });
          respond({ ok: false, error });
          return;
        }
        if ((gameName?.length ?? 0) > 255 || (message?.length ?? 0) > 2000) {
          const error = "Challenge details are too long";
          socket.emit("challenge_error", {
            code: "invalid_request",
            message: error,
          });
          respond({ ok: false, error });
          return;
        }
        if (isRateLimited(userId, "challenge_player")) {
          const error = "Too many challenges; try again shortly";
          socket.emit("challenge_error", {
            code: "rate_limited",
            message: error,
          });
          respond({ ok: false, error });
          return;
        }
        const fromUserName = getSenderMeta(userId).artistName || userId;
        try {
          // Mutual blocklist — createChallenge enforces this too, but dropping
          // at the socket layer avoids pointless DB writes from spammers.
          if (await isEitherBlocked(userId, toUserId)) {
            const error = "Challenge could not be delivered";
            socket.emit("challenge_error", {
              code: "unavailable",
              message: error,
            });
            respond({ ok: false, error });
            return;
          }
          const record = await createChallenge(userId, fromUserName, {
            toUserId,
            gameId,
            gameName,
            message,
          });
          if (record.isNew) {
            try {
              await persistNotification({
                userId: toUserId,
                type: "challenge_incoming",
                title: "🎮 Game Challenge",
                body: `${fromUserName} challenged you to ${record.gameName || gameId}`,
                payload: {
                  challengeId: record.id,
                  fromUserId: userId,
                  gameId,
                  gameTitle: record.gameName,
                },
              });
            } catch (notificationError) {
              console.error(
                "Challenge notification persist error:",
                notificationError,
              );
            }
            const online = presence.has(toUserId);
            if (online) {
              io.to(toUserId).emit("incoming_challenge", record);
            }
          }
          io.to(userId).emit("challenge_persisted", record);
          respond({ ok: true, challenge: record });
        } catch (err) {
          console.error("Challenge persist error:", err);
          const error = "Challenge could not be sent";
          socket.emit("challenge_error", {
            code: "persist_failed",
            message: error,
          });
          respond({ ok: false, error });
        }
      },
    );

    socket.on("request_inbox_sync", () => {
      void syncInbox(userId);
    });

    // ── Voice signaling (WebRTC relay) ──
    socket.on(
      "voice_signal",
      async (data: { toUserId?: string; signal?: unknown } = {}) => {
        const { toUserId, signal } = data;
        if (!toUserId || !signal) return;
        if (isRateLimited(userId, "voice_signal")) return;
        if (await isEitherBlocked(userId, toUserId)) return;
        io.to(toUserId).emit("voice_signal", { fromUserId: userId, signal });
      },
    );

    // ── Studio sessions ──
    socket.on(
      "create_studio_session",
      async (
        data: {
          sessionId?: string;
          projectId?: string | null;
          sessionName?: string;
        } = {},
      ) => {
        try {
          const session = await createStudioSession({
            sessionId: data.sessionId,
            projectId: data.projectId ?? null,
            createdById: userId,
            sessionName: data.sessionName,
          });
          await upsertSessionMember({
            sessionId: session.id,
            userId,
            role: "host",
            status: "active",
          });
          socket.join(getStudioRoom(session.id));
          io.to(userId).emit("studio_session_created", {
            sessionId: session.id,
            projectId: data.projectId ?? null,
            sessionName: data.sessionName || "Studio Session",
          });
        } catch (err) {
          console.error("Create studio session error:", err);
        }
      },
    );

    socket.on(
      "invite_to_studio_session",
      async (
        data: { sessionId?: string; toUserId?: string; role?: string } = {},
      ) => {
        const { sessionId, toUserId } = data;
        const role = ["editor", "reviewer", "viewer"].includes(data.role || "")
          ? (data.role as string)
          : "viewer";
        if (!sessionId || !toUserId) return;
        if (isRateLimited(userId, "invite_to_studio_session")) return;
        if (await isEitherBlocked(userId, toUserId)) return;
        try {
          if (!(await hasStudioPermission(sessionId, userId, "invite"))) return;
          await upsertSessionMember({
            sessionId,
            userId: toUserId,
            role,
            status: "invited",
          });
          await persistNotification({
            userId: toUserId,
            type: "studio_session_invite",
            title: "🎛️ Studio Session Invite",
            body: `${getSenderMeta(userId).artistName || userId} invited you to collaborate.`,
            payload: { sessionId, role, invitedBy: userId },
          });
          io.to(toUserId).emit("studio_session_invite", {
            sessionId,
            invitedBy: userId,
            role,
          });
        } catch (err) {
          console.error("Invite studio session error:", err);
        }
      },
    );

    socket.on(
      "join_studio_session",
      async (data: { sessionId?: string } = {}) => {
        const { sessionId } = data;
        if (!sessionId) return;
        try {
          const member = await getStudioMember(sessionId, userId);
          if (!member) return;
          await activateSessionMember(sessionId, userId);
          try {
            await markStudioSessionInviteNotificationsRead(userId, sessionId);
          } catch (markErr) {
            console.error("Mark studio invite read error:", markErr);
          }
          socket.join(getStudioRoom(sessionId));
          io.to(getStudioRoom(sessionId)).emit("member_joined", {
            sessionId,
            userId,
          });
          io.to(userId).emit(
            "session_sync",
            await buildSessionSyncPayload(sessionId, userId),
          );
        } catch (err) {
          console.error("Join studio session error:", err);
        }
      },
    );

    socket.on("leave_studio_session", (data: { sessionId?: string } = {}) => {
      const { sessionId } = data;
      if (!sessionId) return;
      socket.leave(getStudioRoom(sessionId));
      io.to(getStudioRoom(sessionId)).emit("member_left", {
        sessionId,
        userId,
      });
    });

    const studioEventPermission = (eventType?: string): string | null => {
      switch (eventType) {
        case "PROJECT_SYNC":
        case "TRACK_DELTA_SYNC":
          return "edit";
        case "VOICE_INVITE":
        case "VOICE_ACCEPT":
        case "VOICE_DECLINE":
        case "VOICE_END":
          return "voice";
        default:
          // Unknown event types still require edit rights so viewers/invited
          // members can never inject arbitrary events into a session.
          return "edit";
      }
    };

    socket.on(
      "studio_session_event",
      async (
        data: {
          sessionId?: string;
          event?: { type?: string; fromUserName?: string } & Record<
            string,
            unknown
          >;
        } = {},
      ) => {
        const { sessionId, event } = data;
        if (!sessionId || !event || !event.type) return;
        try {
          const permission = studioEventPermission(event.type);
          if (!(await hasStudioPermission(sessionId, userId, permission)))
            return;
          io.to(getStudioRoom(sessionId)).emit("studio_session_event", {
            sessionId,
            event: {
              ...event,
              fromUserId: userId,
              fromUserName:
                getSenderMeta(userId).artistName ||
                event.fromUserName ||
                userId,
            },
          });
        } catch (err) {
          console.error("Studio session event error:", err);
        }
      },
    );

    socket.on(
      "add_studio_comment",
      async (
        data: {
          sessionId?: string;
          projectId?: string;
          branchId?: string;
          checkpointId?: string;
          trackId?: string;
          clipId?: string;
          content?: string;
          id?: string;
        } = {},
      ) => {
        const {
          sessionId,
          projectId,
          branchId,
          checkpointId,
          trackId,
          clipId,
          content,
        } = data;
        if (!sessionId || !projectId || !content) return;
        try {
          if (!(await hasStudioPermission(sessionId, userId, "comment")))
            return;
          const commentId = data.id || `comment_${randomUUID()}`;
          await AppDataSource.createQueryBuilder()
            .insert()
            .into("studio_comments")
            // Entity-property keys (column-name keys are dropped by TypeORM's
            // metadata validation and inserted as DEFAULT → NOT NULL errors).
            .values({
              id: commentId,
              sessionId,
              projectId,
              branchId: branchId || null,
              checkpointId: checkpointId || null,
              trackId: trackId || null,
              clipId: clipId || null,
              userId,
              content,
            })
            .execute();
          io.to(getStudioRoom(sessionId)).emit("studio_comment_added", {
            id: commentId,
            sessionId,
            projectId,
            branchId: branchId || null,
            checkpointId: checkpointId || null,
            trackId: trackId || null,
            clipId: clipId || null,
            userId,
            content,
          });
        } catch (err) {
          console.error("Add studio comment error:", err);
        }
      },
    );

    socket.on(
      "resolve_studio_comment",
      async (data: { sessionId?: string; commentId?: string } = {}) => {
        const { sessionId, commentId } = data;
        if (!sessionId || !commentId) return;
        try {
          if (!(await hasStudioPermission(sessionId, userId, "comment")))
            return;
          await AppDataSource.createQueryBuilder()
            .update("studio_comments")
            .set({ resolved: true, updatedAt: new Date() })
            .where("id = :commentId AND session_id = :sessionId", {
              commentId,
              sessionId,
            })
            .execute();
          io.to(getStudioRoom(sessionId)).emit("studio_comment_resolved", {
            commentId,
            sessionId,
          });
        } catch (err) {
          console.error("Resolve studio comment error:", err);
        }
      },
    );

    socket.on(
      "create_approval_request",
      async (
        data: {
          sessionId?: string;
          projectId?: string;
          branchId?: string;
          checkpointId?: string;
          approverIds?: string[];
          id?: string;
        } = {},
      ) => {
        const { sessionId, projectId, branchId, checkpointId, approverIds } =
          data;
        if (!sessionId || !projectId || !Array.isArray(approverIds)) return;
        try {
          if (!(await hasStudioPermission(sessionId, userId, "review"))) return;
          const approvalId = data.id || `approval_${randomUUID()}`;
          await AppDataSource.createQueryBuilder()
            .insert()
            .into("studio_approvals")
            .values({
              id: approvalId,
              sessionId,
              projectId,
              branchId: branchId || null,
              checkpointId: checkpointId || null,
              createdById: userId,
              approverIds,
            })
            .execute();
          for (const approverId of approverIds) {
            await persistNotification({
              userId: approverId,
              type: "studio_review_request",
              title: "📝 Review Requested",
              body: `${getSenderMeta(userId).artistName || userId} requested a session review.`,
              payload: { approvalId, sessionId, projectId },
            });
            io.to(approverId).emit("approval_requested", {
              approvalId,
              sessionId,
              projectId,
              requestedBy: userId,
            });
          }
        } catch (err) {
          console.error("Create approval request error:", err);
        }
      },
    );

    socket.on(
      "submit_approval",
      async (
        data: { approvalId?: string; status?: string; reason?: string } = {},
      ) => {
        const { approvalId, status, reason } = data;
        if (
          !approvalId ||
          !["approved", "rejected", "revision-requested"].includes(status || "")
        )
          return;
        try {
          const rows = await AppDataSource.createQueryBuilder()
            .select(["session_id", "approver_ids", "approval_status"])
            .from("studio_approvals", "a")
            .where("a.id = :approvalId", { approvalId })
            .getRawMany();
          const approval = rows[0];
          if (!approval) return;
          const sessionId = String(approval.session_id);
          if (!(await hasStudioPermission(sessionId, userId, "approve")))
            return;
          if (
            Array.isArray(approval.approver_ids) &&
            !approval.approver_ids.includes(userId)
          )
            return;
          const nextStatus = (
            typeof approval.approval_status === "object"
              ? approval.approval_status
              : {}
          ) as Record<string, unknown>;
          nextStatus[userId] = {
            status,
            reason: reason || "",
            timestamp: Date.now(),
          };
          const decisionStates = Object.values(nextStatus).map(
            (entry) => (entry as { status?: string }).status,
          );
          const overallStatus = decisionStates.includes("rejected")
            ? "rejected"
            : decisionStates.length > 0 &&
                decisionStates.every((entry) => entry === "approved")
              ? "approved"
              : decisionStates.includes("revision-requested")
                ? "mixed"
                : "pending";
          await AppDataSource.createQueryBuilder()
            .update("studio_approvals")
            .set({
              approvalStatus: nextStatus,
              overallStatus,
              updatedAt: new Date(),
            })
            .where("id = :approvalId", { approvalId })
            .execute();
          io.to(getStudioRoom(sessionId)).emit("studio_approval_updated", {
            approvalId,
            sessionId,
            approverId: userId,
            status,
            overallStatus,
          });
        } catch (err) {
          console.error("Submit approval error:", err);
        }
      },
    );

    socket.on(
      "send_async_packet",
      async (
        data: {
          sessionId?: string;
          toUserId?: string;
          packetType?: string;
          payload?: Record<string, unknown>;
          id?: string;
        } = {},
      ) => {
        const { sessionId, toUserId, packetType, payload } = data;
        if (!sessionId || !toUserId || !packetType) return;
        if (isRateLimited(userId, "send_async_packet")) return;
        if (await isEitherBlocked(userId, toUserId)) return;
        try {
          const requiredPermission =
            packetType === "remix_request"
              ? "remix"
              : [
                    "review_request",
                    "revision_request",
                    "approval_request",
                  ].includes(packetType)
                ? "review"
                : "edit";
          if (
            !(await hasStudioPermission(sessionId, userId, requiredPermission))
          )
            return;
          const packetId = data.id || `packet_${randomUUID()}`;
          await AppDataSource.createQueryBuilder()
            .insert()
            .into("async_collaboration_packets")
            .values({
              id: packetId,
              sessionId,
              fromUserId: userId,
              toUserId,
              packetType,
              payload: payload || {},
            })
            .execute();
          if (presence.has(toUserId)) {
            io.to(toUserId).emit("async_packet_received", {
              id: packetId,
              sessionId,
              fromUserId: userId,
              toUserId,
              packetType,
              status: "pending",
              payload: payload || {},
              createdAt: Date.now(),
            });
          }
        } catch (err) {
          console.error("Send async packet error:", err);
        }
      },
    );

    socket.on(
      "apply_async_packet",
      async (
        data: {
          packetId?: string;
          status?: string;
          responsePayload?: unknown;
        } = {},
      ) => {
        const { packetId, status, responsePayload } = data;
        if (!packetId) return;
        try {
          const rows = await AppDataSource.createQueryBuilder()
            .update("async_collaboration_packets")
            .set({
              status: status || "applied",
              responsePayload: responsePayload ?? null,
              appliedAt: new Date(),
            })
            .where("id = :packetId AND to_user_id = :userId", {
              packetId,
              userId,
            })
            .returning(["session_id", "from_user_id"])
            .execute();
          const packet = rows.raw?.[0] ?? rows.generatedMaps?.[0];
          if (!packet) return;
          io.to(String(packet.from_user_id)).emit("async_packet_applied", {
            packetId,
            sessionId: packet.session_id,
            appliedBy: userId,
          });
        } catch (err) {
          console.error("Apply async packet error:", err);
        }
      },
    );

    socket.on(
      "create_remix",
      async (
        data: {
          sourceProjectId?: string;
          remixProjectId?: string;
          lineageChain?: unknown[];
          id?: string;
        } = {},
      ) => {
        const { sourceProjectId, remixProjectId, lineageChain } = data;
        if (!remixProjectId) return;
        try {
          const lineageId = data.id || `lineage_${randomUUID()}`;
          const lineage = Array.isArray(lineageChain) ? lineageChain : [];
          await AppDataSource.createQueryBuilder()
            .insert()
            .into("remix_lineage")
            .values({
              id: lineageId,
              remixProjectId,
              sourceProjectId: sourceProjectId || null,
              remixerId: userId,
              lineage,
              depth: Math.max(1, lineage.length || 1),
              attribution: {
                remixer: getSenderMeta(userId).artistName || userId,
              },
            })
            // Insert values map via entity PROPERTY names; orUpdate arrays are
            // emitted verbatim, so they must be DATABASE column names.
            .orUpdate(
              [
                "source_project_id",
                "remixer_id",
                "lineage",
                "depth",
                "attribution",
              ],
              ["remix_project_id"],
            )
            .execute();
          io.to(userId).emit("remix_lineage_created", {
            id: lineageId,
            remixProjectId,
            sourceProjectId: sourceProjectId || null,
          });
        } catch (err) {
          console.error("Create remix lineage error:", err);
        }
      },
    );

    socket.on(
      "request_session_sync",
      async (data: { sessionId?: string } = {}) => {
        const { sessionId } = data;
        if (!sessionId) return;
        try {
          if (!(await hasStudioPermission(sessionId, userId, null))) return;
          io.to(userId).emit(
            "session_sync",
            await buildSessionSyncPayload(sessionId, userId),
          );
        } catch (err) {
          console.error("Session sync error:", err);
        }
      },
    );

    // ── Parties / Squads ──
    socket.on(
      "create_party",
      (data: { partyId?: string; gameId?: string } = {}) => {
        if (isRateLimited(userId, "create_party")) return;
        const partyId = data.partyId || `party_${randomUUID()}`;
        const leaderMeta = getSenderMeta(userId);
        // One lobby per user: creating while in another lobby vacates it so
        // the directory never lists this player twice.
        removeUserFromAllParties();
        parties.set(partyId, {
          leaderId: userId,
          members: [{ userId, artistName: leaderMeta.artistName || userId }],
          gameId: data.gameId || "global",
        });
        socket.join(getPartyRoom(partyId));
        io.to(userId).emit("party_created", {
          partyId,
          leaderId: userId,
          members: [{ userId, artistName: leaderMeta.artistName || userId }],
        });
        broadcastLobbyList();
      },
    );

    socket.on(
      "invite_to_party",
      async (
        data: { toUserId?: string; partyId?: string; gameId?: string } = {},
      ) => {
        const { toUserId, partyId, gameId } = data;
        if (!toUserId || !partyId) return;
        if (isRateLimited(userId, "invite_to_party")) return;
        if (await isEitherBlocked(userId, toUserId)) return;
        const party = parties.get(partyId);
        if (!party) return;
        io.to(toUserId).emit("party_invite", {
          fromUserId: userId,
          fromUserName: getSenderMeta(userId).artistName || userId,
          partyId,
          gameId: gameId || party.gameId,
        });
      },
    );

    const removeUserFromAllParties = (): boolean => {
      let removed = false;
      parties.forEach((party, partyId) => {
        if (!party.members.some((m) => m.userId === userId)) return;
        // Resolved match lobbies end wholesale when either player vacates —
        // filtering the leaver out would strand the survivor in a dead room.
        if (resolvedMatchLobbies.has(partyId)) {
          removed = true;
          socket.leave(getPartyRoom(partyId));
          endResolvedMatchLobby(partyId, "player_vacated");
          return;
        }
        removed = true;
        party.members = party.members.filter((m) => m.userId !== userId);
        if (party.members.length > 0 && party.leaderId === userId) {
          party.leaderId = party.members[0].userId;
          io.to(getPartyRoom(partyId)).emit("host_transferred", {
            partyId,
            newHostId: party.leaderId,
            newHostName: party.members[0].artistName || party.leaderId,
          });
        }
        if (party.members.length === 0) parties.delete(partyId);
        socket.leave(getPartyRoom(partyId));
        io.to(getPartyRoom(partyId)).emit("user_left_party", { userId });
      });
      return removed;
    };

    socket.on("join_party", (data: { partyId?: string } = {}) => {
      const { partyId } = data;
      if (!partyId) return;
      const party = parties.get(partyId);
      if (!party) {
        // Tell the joiner the lobby is gone so their UI can reset instead of
        // waiting forever for a user_joined_party that will never come.
        io.to(userId).emit("party_join_failed", {
          partyId,
          reason: "lobby_not_found",
        });
        return;
      }
      const alreadyMember = party.members.some((m) => m.userId === userId);
      if (!alreadyMember) {
        // Capacity guard: the directory advertises maxPlayers 4; enforce it
        // so joiners never overflow a full lobby.
        if (party.members.length >= PARTY_MAX_PLAYERS) {
          io.to(userId).emit("party_join_failed", {
            partyId,
            reason: "lobby_full",
          });
          return;
        }
        // One lobby per user: joining a new party always leaves the old one
        // so the directory never shows the same player in two lobbies.
        removeUserFromAllParties();
        const memberMeta = getSenderMeta(userId);
        party.members.push({
          userId,
          artistName: memberMeta.artistName || userId,
        });
      }
      socket.join(getPartyRoom(partyId));
      io.to(getPartyRoom(partyId)).emit("user_joined_party", {
        userId,
        artistName: getSenderMeta(userId).artistName || userId,
      });
      broadcastLobbyList();
    });

    socket.on("leave_party", (data: { partyId?: string } = {}) => {
      const { partyId } = data;
      if (!partyId) return;
      // Leaving a resolved challenge/matchmaking lobby ends the WHOLE match:
      // a 2-player game cannot continue with one side gone, and keeping the
      // room around would strand the survivor in a dead lobby.
      if (resolvedMatchLobbies.has(partyId)) {
        endResolvedMatchLobby(partyId, "player_left");
        broadcastLobbyList();
        return;
      }
      const party = parties.get(partyId);
      if (party) {
        party.members = party.members.filter((m) => m.userId !== userId);
        // Host transfer: promote the next member so the lobby stays valid.
        if (party.members.length > 0 && party.leaderId === userId) {
          party.leaderId = party.members[0].userId;
        }
        if (party.members.length === 0) parties.delete(partyId);
      }
      socket.leave(getPartyRoom(partyId));
      io.to(getPartyRoom(partyId)).emit("user_left_party", { userId });
      broadcastLobbyList();
    });

    socket.on(
      "party_launch_game",
      (data: { partyId?: string; gameId?: string } = {}) => {
        const { partyId, gameId } = data;
        if (!partyId || !gameId) return;
        const party = parties.get(partyId);
        if (!party || party.leaderId !== userId) return;
        io.to(getPartyRoom(partyId)).emit("party_launch_game", {
          partyId,
          gameId,
        });
        broadcastLobbyList();
      },
    );

    socket.on(
      "send_party_message",
      (data: { partyId?: string; message?: string } = {}) => {
        const { partyId } = data;
        const message = normalizeChatMessage(data.message);
        const party = partyId ? parties.get(partyId) : undefined;
        if (
          !validSocketId(partyId) ||
          !message ||
          !party?.members.some((member) => member.userId === userId)
        )
          return;
        io.to(getPartyRoom(partyId)).emit("party_message", {
          roomId: partyId,
          fromUserId: userId,
          fromUserName: getSenderMeta(userId).artistName || userId,
          message,
          timestamp: Date.now(),
        });
      },
    );

    // Link-style studio phase grid. This is not Ableton Link; it is a small
    // shared phase packet over the studio party room. Only party members may
    // send, and the sender never receives its own packet back.
    socket.on(
      "studio_link_phase",
      (
        data: {
          partyKey?: string;
          bpm?: number;
          quantum?: number;
          phase?: number;
          sentAt?: number;
        } = {},
      ) => {
        const partyKey = data.partyKey;
        const bpm = Number(data.bpm);
        const quantum = Number(data.quantum);
        const phase = Number(data.phase);
        const sentAt = Number(data.sentAt);
        if (!validSocketId(partyKey)) return;
        if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) return;
        if (!Number.isFinite(quantum) || quantum < 1 || quantum > 16) return;
        if (!Number.isFinite(phase) || !Number.isFinite(sentAt)) return;
        const party = parties.get(partyKey);
        if (!party || !party.members.some((member) => member.userId === userId)) {
          return;
        }
        if (isRateLimited(userId, "studio_link_phase")) return;
        socket.to(getPartyRoom(partyKey)).emit("studio_link_phase", {
          partyKey,
          bpm,
          quantum,
          phase,
          sentAt,
          fromUserId: userId,
        });
      },
    );

    // ── In-match multiplayer relays ──
    // The clients emit live-match events (score, chat, replays, spectator
    // reactions) and previously the server had NO handlers for them — the
    // events died on arrival and online matches never actually synced.
    // Each relay is membership-guarded (only players in the lobby room) and
    // rate limited, and uses socket.to(room) so the sender never sees its
    // own packet echoed back.

    socket.on(
      "party_started",
      (data: { partyId?: string; gameId?: string } = {}) => {
        const { partyId, gameId } = data;
        const party = partyId ? parties.get(partyId) : undefined;
        if (!party || !party.members.some((m) => m.userId === userId)) return;
        if (isRateLimited(userId, "party_started")) return;
        io.to(getPartyRoom(partyId)).emit("party_started", { partyId, gameId });
        broadcastLobbyList();
      },
    );

    socket.on("game_state_update", (update: Record<string, any> = {}) => {
      const { lobbyId } = update;
      const party = lobbyId ? parties.get(lobbyId) : undefined;
      if (!party || !party.members.some((m) => m.userId === userId)) return;
      if (isRateLimited(userId, "game_state_update")) return;
      socket.to(getPartyRoom(lobbyId)).emit("game_state_update", {
        ...update,
        fromUserId: userId,
      });
    });

    socket.on("replay_snapshot", (snapshot: Record<string, any> = {}) => {
      const { lobbyId } = snapshot;
      const party = lobbyId ? parties.get(lobbyId) : undefined;
      if (!party || !party.members.some((m) => m.userId === userId)) return;
      if (isRateLimited(userId, "replay_snapshot")) return;
      socket.to(getPartyRoom(lobbyId)).emit("replay_snapshot", {
        ...snapshot,
        fromUserId: userId,
      });
    });

    // Live lobby chat — the client emits full message objects; keep the
    // legacy send_party_message event above working for older clients too.
    socket.on("lobby_chat_message", (msg: Record<string, any> = {}) => {
      const lobbyId = msg.lobbyId;
      const message = normalizeChatMessage(msg.text ?? msg.message);
      const party = lobbyId ? parties.get(lobbyId) : undefined;
      if (
        !validSocketId(lobbyId) ||
        !message ||
        !party?.members.some((m) => m.userId === userId)
      )
        return;
      if (isRateLimited(userId, "send_party_message")) return;
      socket.to(getPartyRoom(lobbyId)).emit("lobby_chat_message", {
        id:
          typeof msg.id === "string"
            ? msg.id.slice(0, 64)
            : `lobby-msg-${Date.now()}`,
        lobbyId,
        fromUserId: userId,
        fromUserName: getSenderMeta(userId).artistName || userId,
        text: message,
        timestamp:
          typeof msg.timestamp === "number" ? msg.timestamp : Date.now(),
      });
    });

    // Spectators join the party room so live score/chat packets reach them.
    // They cannot SEND party chat/state (relays are membership-guarded).
    socket.on("join_spectate", (data: { lobbyId?: string } = {}) => {
      const { lobbyId } = data;
      if (!validSocketId(lobbyId)) return;
      const party = parties.get(lobbyId);
      if (!party || party.members.length === 0) return;
      if (isRateLimited(userId, "join_spectate")) return;
      socket.join(getPartyRoom(lobbyId));
      io.to(getPartyRoom(lobbyId)).emit("spectator_joined", {
        lobbyId,
        userId,
      });
    });

    socket.on("stop_spectating", () => {
      // Sockets leave rooms on disconnect; kept as a no-op for API symmetry.
    });

    socket.on("spectator_reaction", (r: Record<string, any> = {}) => {
      const { lobbyId } = r;
      if (!validSocketId(lobbyId)) return;
      const party = parties.get(lobbyId);
      if (!party || party.members.length === 0) return;
      if (isRateLimited(userId, "spectator_reaction")) return;
      socket.to(getPartyRoom(lobbyId)).emit("spectator_reaction", {
        ...r,
        fromUserId: userId,
      });
    });

    socket.on("spectator_chat_message", (msg: Record<string, any> = {}) => {
      const { lobbyId } = msg;
      const message = normalizeChatMessage(msg.text);
      if (!validSocketId(lobbyId) || !message) return;
      const party = parties.get(lobbyId);
      if (!party || party.members.length === 0) return;
      if (isRateLimited(userId, "send_party_message")) return;
      socket.to(getPartyRoom(lobbyId)).emit("spectator_chat_message", {
        id: typeof msg.id === "string" ? msg.id.slice(0, 64) : undefined,
        lobbyId,
        fromUserId: userId,
        fromUserName: getSenderMeta(userId).artistName || userId,
        text: message,
        timestamp: Date.now(),
      });
    });

    // ── Matchmaking ──
    socket.on("queue_for_match", (data: { gameId?: string } = {}) => {
      const { gameId } = data;
      if (!gameId) return;
      if (isRateLimited(userId, "queue_for_match")) return;
      if (!matchmakingQueues.has(gameId)) matchmakingQueues.set(gameId, []);
      const queue = matchmakingQueues.get(gameId)!;
      if (!queue.find((q) => q.userId === userId)) {
        queue.push({ userId, socketId: socket.id, timestamp: Date.now() });
      }
      if (queue.length >= 2) {
        const player1 = queue.shift();
        const player2 = queue.shift();
        if (player1 && player2) {
          // Provision a shared lobby for the pair so the matched opponents
          // land in the SAME room: score sync, lobby chat, spectate discovery
          // all work off the parties registry.
          const partyId = `party_${randomUUID()}`;
          parties.set(partyId, {
            leaderId: player1.userId,
            gameId,
            members: [
              {
                userId: player1.userId,
                artistName:
                  getSenderMeta(player1.userId).artistName || player1.userId,
              },
              {
                userId: player2.userId,
                artistName:
                  getSenderMeta(player2.userId).artistName || player2.userId,
              },
            ],
          });
          resolvedMatchLobbies.set(partyId, "matchmaking");
          io.to(player1.userId).emit("match_found", {
            opponentId: player2.userId,
            gameId,
            partyId,
          });
          io.to(player2.userId).emit("match_found", {
            opponentId: player1.userId,
            gameId,
            partyId,
          });
          broadcastLobbyList();
        }
      }
    });

    socket.on("cancel_match", (data: { gameId?: string } = {}) => {
      const { gameId } = data;
      if (!gameId) return;
      const queue = matchmakingQueues.get(gameId);
      if (queue) {
        matchmakingQueues.set(
          gameId,
          queue.filter((q) => q.userId !== userId),
        );
      }
    });

    // ── Neural sync ──
    socket.on(
      "neural_sync_request",
      async (data: { toUserId?: string; syncType?: string } = {}) => {
        const { toUserId, syncType } = data;
        if (!toUserId) return;
        if (isRateLimited(userId, "neural_sync_request")) return;
        if (await isEitherBlocked(userId, toUserId)) return;
        io.to(toUserId).emit("neural_sync_invite", {
          fromUserId: userId,
          fromUserName: getSenderMeta(userId).artistName || userId,
          syncType: syncType || "FULL_DASHBOARD",
        });
      },
    );

    socket.on(
      "neural_sync_approve",
      async (data: { toUserId?: string; syncData?: unknown } = {}) => {
        const { toUserId, syncData } = data;
        if (!toUserId) return;
        if (isRateLimited(userId, "neural_sync_approve")) return;
        if (await isEitherBlocked(userId, toUserId)) return;
        io.to(toUserId).emit("neural_sync_complete", {
          fromUserId: userId,
          fromUserName: getSenderMeta(userId).artistName || userId,
          syncData,
        });
      },
    );

    // ── Shareable game invites (live socket path; mirrors REST) ──
    socket.on(
      "issue_game_invite",
      async (
        data: {
          gameId?: string;
          mode?: InviteMode;
          targetUserId?: string;
          payload?: Record<string, unknown>;
          ttlSeconds?: number;
        } = {},
      ) => {
        const { gameId, mode, targetUserId, payload, ttlSeconds } = data;
        if (!gameId || !mode) {
          socket.emit("issue_game_invite_failed", {
            error: "gameId and mode are required",
          });
          return;
        }
        try {
          const issued = await issueInviteRecord({
            gameId,
            mode,
            createdById: userId,
            targetUserId: targetUserId ?? null,
            payload: payload ?? null,
            ttlSeconds,
          });
          socket.emit("game_invite_issued", issued);
        } catch (err) {
          socket.emit("issue_game_invite_failed", {
            error: (err as Error).message,
          });
        }
      },
    );

    socket.on("redeem_game_invite", async (data: { token?: string } = {}) => {
      const { token } = data;
      if (!token) {
        socket.emit("redeem_game_invite_failed", {
          error: "token is required",
        });
        return;
      }
      try {
        const consumed = await consumeInviteRecord(token, userId);
        io.to(userId).emit("game_invite_redeemed", consumed);
      } catch (err) {
        socket.emit("redeem_game_invite_failed", {
          token,
          error: (err as Error).message,
        });
      }
    });

    socket.on("resolve_game_invite", async (data: { token?: string } = {}) => {
      const { token } = data;
      if (!token) return;
      try {
        socket.emit("game_invite_resolved", await resolveInviteRecord(token));
      } catch {
        // silent — receiver is best-effort
      }
    });

    // ── Split-screen sync (online co-op where each player runs the game on
    // their own device). The "host" starts the session, emits snapshots;
    // the "guest" mirrors them. We replay state snapshots through a tuple
    //    (lobbyId, snapshotType, payload)
    // so a guest on a slow Wi-Fi connection can drop frames without us
    // queueing an unbounded backlog. ──
    socket.on(
      "split_screen_register",
      (data: { lobbyId?: string; role?: "host" | "guest" } = {}) => {
        const { lobbyId, role } = data;
        if (!lobbyId || (role !== "host" && role !== "guest")) return;
        let pair = splitScreenPeers.get(lobbyId);
        if (!pair) {
          pair = { hostId: "", guestId: "" };
          splitScreenPeers.set(lobbyId, pair);
        }
        // ── Host arbitration ──
        // Whichever socket registers first gets the host slot. A second
        // client claiming host is silently downgraded to guest so two
        // devices opening the same URL don't both think they're hosts.
        const effectiveRole =
          role === "host" && pair.hostId && pair.hostId !== userId
            ? "guest"
            : role;
        // ── Pair capacity ──
        // Split-screen is strictly 2 players. A third device claiming the
        // occupied guest slot is rejected instead of silently stealing it.
        if (
          effectiveRole === "guest" &&
          pair.guestId &&
          pair.guestId !== userId
        ) {
          io.to(userId).emit("split_screen_pair_full", { lobbyId });
          return;
        }
        if (effectiveRole === "host") pair.hostId = userId;
        else pair.guestId = userId;
        socket.join(`split:${lobbyId}`);
        // Tell the registering client what role we assigned so they can
        // update their UI even on the silent downgrade.
        io.to(userId).emit("split_screen_role_assigned", {
          lobbyId,
          role: effectiveRole,
          requestedRole: role,
        });
        io.to(`split:${lobbyId}`).emit("split_screen_ready", {
          lobbyId,
          hostId: pair.hostId,
          guestId: pair.guestId,
        });
        // Late-join bootstrap: a freshly registered partner immediately
        // receives the peer's most recent snapshot so their HUD is never
        // blank until the next relay (which may be >1s away on the rate
        // limiter). Also re-syncs a peer after a socket reconnect.
        const partnerId = effectiveRole === "host" ? pair.guestId : pair.hostId;
        if (partnerId && pair.lastSnapshot) {
          io.to(userId).emit("split_screen_snapshot", {
            lobbyId,
            fromUserId: partnerId,
            snapshot: pair.lastSnapshot,
          });
        }
      },
    );

    socket.on(
      "split_screen_sync",
      (
        data: {
          lobbyId?: string;
          snapshot?: {
            level?: string;
            score?: number;
            position?: { x: number; y: number };
            turn?: "host" | "guest";
            ts?: number;
          };
        } = {},
      ) => {
        const { lobbyId, snapshot } = data;
        if (!lobbyId || !snapshot) return;
        if (isRateLimited(userId, "split_screen_sync")) return;
        // Emit only to the OTHER side of the pair so the originator never
        // sees its own snapshot echoed back. Membership check: only the
        // registered host or guest of THIS pair may feed snapshots — a
        // bystander who knows the lobbyId can never inject state.
        const pair = splitScreenPeers.get(lobbyId);
        if (!pair) return;
        if (pair.hostId !== userId && pair.guestId !== userId) return;
        const relayed = {
          ...snapshot,
          ts: snapshot.ts ?? Date.now(),
        };
        // Cache BEFORE the partner check: a host playing solo has no partner
        // to relay to, but their latest frame must still be kept so a
        // late-joining guest is bootstrapped with it on registration.
        pair.lastSnapshot = relayed;
        const partnerId = pair.hostId === userId ? pair.guestId : pair.hostId;
        if (!partnerId) return;
        io.to(partnerId).emit("split_screen_snapshot", {
          lobbyId,
          fromUserId: userId,
          snapshot: relayed,
        });
      },
    );

    socket.on("split_screen_drop", (data: { lobbyId?: string } = {}) => {
      const { lobbyId } = data;
      if (!lobbyId) return;
      const pair = splitScreenPeers.get(lobbyId);
      if (!pair) return;
      if (pair.hostId === userId) pair.hostId = "";
      if (pair.guestId === userId) pair.guestId = "";
      if (!pair.hostId && !pair.guestId) {
        splitScreenPeers.delete(lobbyId);
      }
      socket.leave(`split:${lobbyId}`);
      io.to(`split:${lobbyId}`).emit("split_screen_ended", { lobbyId });
    });

    // ── Live-stream / Go-Live lifecycle ──
    socket.on(
      "live_stream_start",
      async (
        data: {
          platform?: "smuve" | "twitch" | "kick";
          gameId?: string;
          lobbyId?: string;
          payload?: Record<string, unknown>;
        } = {},
      ) => {
        const { platform, gameId, lobbyId, payload } = data;
        if (!platform) {
          socket.emit("live_stream_failed", { error: "platform required" });
          return;
        }
        if (isRateLimited(userId, "live_stream_start")) {
          socket.emit("live_stream_failed", { error: "rate limited" });
          return;
        }
        try {
          const meta = getSenderMeta(userId);
          const issued = await startLiveStream({
            hostId: userId,
            hostDisplayName: meta.artistName,
            platform,
            gameId,
            lobbyId,
            payload,
          });
          // Tell the host the share URL right away so they can paste it
          // into the popup landing page or copy from the side panel.
          socket.emit("live_stream_started", issued);
          cancelPresenceHostEnd(String(userId));
          // Broadcast presence metadata so peers see a "LIVE" indicator.
          presence.set(userId, {
            socketId: socket.id,
            metadata: {
              ...presence.get(userId)?.metadata,
              live: true,
              livePlatform: platform,
              liveShareToken: issued.shareToken,
              liveGameId: issued.gameId ?? undefined,
            },
          });
          void broadcastOnlineUsers();
          emitLiveDirectoryChanged("started");
          void announceFriendWentLive(String(userId), {
            shareToken: issued.shareToken,
            platform,
            gameId: issued.gameId ?? null,
            hostDisplayName: meta.artistName,
          });
        } catch (err) {
          socket.emit("live_stream_failed", {
            platform,
            error: (err as Error).message,
          });
        }
      },
    );

    socket.on("live_stream_end", async (_data: { streamId?: number } = {}) => {
      if (isRateLimited(userId, "live_stream_end")) return;
      try {
        const result = await endStreamAndRetireCard(userId);
        presence.set(userId, {
          socketId: socket.id,
          metadata: {
            ...presence.get(userId)?.metadata,
            live: false,
          },
        });
        void broadcastOnlineUsers();
        emitLiveDirectoryChanged("ended");
        io.to(userId).emit("live_stream_ended", result);
        // Viewers in the live room must stop the player even if the REST
        // path was used to end the broadcast.
        liveHosts.delete(socket.id);
        cancelPresenceHostEnd(String(userId));
        if (result?.streamId) {
          const streamId = Number(result.streamId);
          primaryHosts.delete(streamId);
          liveSources.delete(streamId);
          cancelHostDropGrace(streamId);
          socket.leave(getLiveRoom(streamId));
          io.to(getLiveRoom(streamId)).emit("live_stream_ended", result);
        }
      } catch (err) {
        socket.emit("live_stream_failed", {
          stage: "end",
          error: (err as Error).message,
        });
      }
    });

    socket.on("live_stream_resolve", async (data: { token?: string } = {}) => {
      const { token } = data;
      if (!token) return;
      try {
        socket.emit("live_stream_resolved", await resolveViewerJoin(token));
      } catch {
        // silent — receiver is best-effort
      }
    });

    registerLiveSignaling(socket, userId);

    // ── Legacy squad handlers (kept for compatibility) ──
    socket.on("INITIALIZE_SQUAD", () => {
      const squadId = `squad_${randomUUID()}`;
      socket.join(squadId);
      io.to(userId).emit("SQUAD_CREATED", { squadId, members: [userId] });
    });

    socket.on(
      "SEND_DIRECT_MESSAGE",
      async (data: { toUserId?: string; message?: string } = {}) => {
        const { toUserId } = data;
        const message = normalizeChatMessage(data.message);
        if (!validSocketId(toUserId) || !message) return;
        if (isRateLimited(userId, "send_message")) return;
        if (await isEitherBlocked(userId, toUserId)) return;
        try {
          await persistMessage({ fromUserId: userId, toUserId, message });
          io.to(toUserId).emit("RECEIVE_DIRECT_MESSAGE", {
            fromUserId: userId,
            message,
            timestamp: new Date(),
          });
        } catch (err) {
          console.error("DM Error:", err);
        }
      },
    );

    // Live relays must be torn down before Socket.IO clears the room set,
    // and the other side of each connection must hear about it.
    socket.on("disconnecting", () => {
      const host = liveHosts.get(socket.id);
      if (host && primaryHosts.get(host.streamId) === socket.id) {
        // Keep the host entry (and the last source) until the grace timer
        // expires: `disconnecting` runs before Socket.IO clears the room
        // set, and deleting here used to make `disconnect` see no host and
        // skip the grace schedule entirely. Viewers get a recoverable drop
        // signal now, not a permanent end. Only the elected socket's loss is
        // a drop; a secondary tab leaving must not disturb the viewers.
        socket.to(getLiveRoom(host.streamId)).emit("live_stream_host_dropped", {
          streamId: host.streamId,
          streamToken: host.token,
        });
      }
      const viewer = liveViewers.get(socket.id);
      if (viewer) {
        liveViewers.delete(socket.id);
        socket.to(getLiveRoom(viewer.streamId)).emit(
          "live_stream_viewer_left",
          { streamId: viewer.streamId, socketId: socket.id },
        );
      }
    });

    socket.on("disconnect", () => {
      // Only drop presence when the LAST socket for this user disconnects —
      // the social and matchmaking clients each hold their own socket, and
      // losing one must not flicker the user offline while the other lives.
      // Capture the live flag BEFORE any presence cleanup: the trailing
      // live-stream teardown must know whether this user was streaming,
      // even when their last socket just took the presence row with it.
      const wasLive = !!presence.get(userId)?.metadata?.live;
      // Relay bookkeeping must not outlive the socket: a stale viewer entry
      // makes the host offer to a dead socket, and a stale host entry would
      // keep replaying a broadcast nobody is serving.
      const viewerRelay = liveViewers.get(socket.id);
      liveViewers.delete(socket.id);
      if (viewerRelay) {
        // Without this the host keeps a dead peer alive for the rest of the
        // broadcast, so its viewer list and its senders never recover.
        for (const hostSocketId of hostSocketIdsFor(viewerRelay.streamId)) {
          io.to(hostSocketId).emit("live_stream_viewer_left", {
            streamId: viewerRelay.streamId,
            socketId: socket.id,
          });
        }
      }
      const hostRelay = liveHosts.get(socket.id);
      if (hostRelay) {
        liveHosts.delete(socket.id);
        // Keep the source during the grace window so a viewer joining while
        // the host reconnects still learns which picture was live.
        if (primaryHosts.get(hostRelay.streamId) === socket.id) {
          primaryHosts.delete(hostRelay.streamId);
        }
        scheduleHostDropGrace(hostRelay.streamId, hostRelay.hostId);
      }
      // This socket's seat goes with it. The room row is kept while another
      // socket of the same user still sits there (a second tab stays on stage).
      const departedRoom = socketRooms.get(socket.id);
      if (departedRoom) leaveRoomSeat(socket, departedRoom);
      // Stage state is keyed per socket, so these entries must go with it.
      rateBuckets.delete(`${userId}:${socket.id}`);
      leaveStageVoice(socket.id);
      pruneStageAudience(socket.id);
      const userSockets = socketIdsByUser.get(userId);
      userSockets?.delete(socket.id);
      const isLastSocket = !userSockets || userSockets.size === 0;
      if (isLastSocket) {
        socketIdsByUser.delete(userId);
        presence.delete(userId);
        userRooms.delete(userId);
        rateBuckets.delete(userId);
        void broadcastOnlineUsers();
      }
      matchmakingQueues.forEach((queue, gameId) => {
        matchmakingQueues.set(
          gameId,
          queue.filter((q) => q.userId !== userId),
        );
      });
      // Remove the user from any parties/lobbies so the authoritative lobby
      // directory never shows ghost lobbies for disconnected players, and
      // promote the next member when the leader drops.
      let partyChanged = false;
      parties.forEach((party, partyId) => {
        if (!party.members.some((m) => m.userId === userId)) return;
        partyChanged = true;
        // A resolved challenge/match lobby dies with its player — the pair
        // cannot continue, so tear the room down instead of ghosting it.
        if (resolvedMatchLobbies.has(partyId)) {
          endResolvedMatchLobby(partyId, "disconnected");
          return;
        }
        party.members = party.members.filter((m) => m.userId !== userId);
        if (party.members.length === 0) {
          parties.delete(partyId);
        } else if (party.leaderId === userId) {
          party.leaderId = party.members[0].userId;
          io.to(getPartyRoom(partyId)).emit("host_transferred", {
            partyId,
            newHostId: party.leaderId,
            newHostName: party.members[0].artistName || party.leaderId,
          });
        }
      });
      if (partyChanged) broadcastLobbyList();
      // Clean up any split-screen session this user was hosting or joining
      // so the orphan peer immediately gets a split_screen_ended event.
      splitScreenPeers.forEach((pair, lobbyId) => {
        if (pair.hostId !== userId && pair.guestId !== userId) return;
        const partnerId = pair.hostId === userId ? pair.guestId : pair.hostId;
        if (pair.hostId === userId) pair.hostId = "";
        if (pair.guestId === userId) pair.guestId = "";
        if (!pair.hostId && !pair.guestId) {
          splitScreenPeers.delete(lobbyId);
        } else if (partnerId) {
          io.to(partnerId).emit("split_screen_ended", {
            lobbyId,
            reason: "peer_disconnected",
          });
        }
      });
      // A host that is gone must lose the row — but not instantly. A phone
      // that locks its screen, a closed lid or a one-second tunnel drop all
      // look like this, and ending at once deactivated the row the host's
      // re-registration needs, so a brief blip killed the share link for good.
      // The grace timer decides, and coming back inside it cancels the end.
      if (isLastSocket && wasLive && !hostRelay) {
        schedulePresenceHostEnd(
          userId,
          () => !!presence.get(userId)?.metadata?.live,
        );
      }
    });
  });

  return io;
};
