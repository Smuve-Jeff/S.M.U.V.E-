import type { AvatarDesign } from "./avatar-design";

/** Whole-body moves the performer can be asked to play. */
export type StageMove = "wave" | "point" | "spin" | "jump";

/** Stage energy: drives how hard the performer and the lights move. */
export type StageMood = "groove" | "hype" | "chill";

export const STAGE_MOVE_IDS: readonly StageMove[] = [
  "wave",
  "point",
  "spin",
  "jump",
];

export const STAGE_MOOD_IDS: readonly StageMood[] = ["groove", "hype", "chill"];

/**
 * Where one artist is standing on the stage floor.
 *
 * `seq` is monotonic per sending socket; `userId`, `socketId` and `ts` are
 * stamped by the server. One artist can have two tabs open, so the sequence
 * only orders packets from the same socket.
 */
export interface StagePose {
  x: number;
  z: number;
  heading: number;
  speed: number;
  seq: number;
  gesture?: StageMove;
  gestureSeq?: number;
  ts?: number;
  userId?: string;
  /** Server-assigned id of the socket that sent this pose. */
  socketId?: string;
}

/**
 * What one artist publishes to everyone else standing in a live room.
 *
 * `roomId` and `userId` are stamped by the server, never trusted from the
 * sender.
 */
export interface StageRoomPresence {
  artistName: string;
  avatar: AvatarDesign;
  gesture: StageMove;
  /** Increases on every gesture so a repeated move still animates. */
  gestureSeq?: number;
  mood: StageMood;
  /** The artist is sharing the name of their current project. */
  hosting: boolean;
  /** Title of the project the host is working on (audio is not streamed). */
  nowPlaying?: string;
  /** Tempo the host's project is running at. */
  bpm?: number;
  /** Server-assigned sender id. */
  userId?: string;
  /** Set on the packet that removes an artist from the room. */
  left?: boolean;
  ts?: number;
}

/** Whether this tab performs on the stage or only watches it. */
export type StageRoomRole = "performer" | "audience";

/** Server-owned settings for one live room. */
export interface StageRoomState {
  roomId: string;
  /** First artist in the room; only the host can lock, mute or remove. */
  hostId: string;
  /** A locked room refuses new artists until the host unlocks it. */
  locked: boolean;
  /** Artists the host has muted; their chat is dropped by the server. */
  muted: string[];
  /** How many tabs are watching without performing. */
  audience: number;
}

/** One room in the public room list. */
export interface StageRoomListing {
  roomId: string;
  /** Artists standing on the floor. */
  artists: number;
  audience: number;
  locked: boolean;
}

/** Measured health of the live room connection. */
export interface StageRoomStats {
  /** Round trip to the server in milliseconds; null before the first sample. */
  rttMs: number | null;
  /** Pose packets that arrived from peers. */
  received: number;
  /** Pose packets that moved a performer. */
  applied: number;
  /** Packets dropped as stale, from a blocked artist, or for an unknown row. */
  dropped: number;
}

/** The room's shared beat, so every tab dances on the same count. */
export interface StageRoomBeat {
  bpm: number;
  /** Position inside the current beat, 0 up to 1. */
  phase: number;
  /** False until a clock sample lands; the stage then uses its local clock. */
  synced: boolean;
}

/** One opt-in voice peer in a live room. */
export interface StageVoicePeer {
  socketId: string;
  userId?: string;
}

/** Relay envelope for the room voice mesh. */
export type StageVoiceEvent =
  | { kind: "joined"; socketId: string; userId?: string }
  | { kind: "left"; socketId: string }
  | { kind: "signal"; fromSocketId: string; signal: unknown };

/** A peer performer currently standing on this artist's stage. */
export interface StageRemoteArtist {
  userId: string;
  artistName: string;
  design: AvatarDesign;
  gesture: StageMove;
  gestureSeq: number;
  mood: StageMood;
  hosting: boolean;
  nowPlaying?: string;
  bpm?: number;
  /** Latest relayed position; absent until the peer moves or is replayed. */
  pose?: StagePose;
  poseSeenAt?: number;
  lastSeen: number;
}
