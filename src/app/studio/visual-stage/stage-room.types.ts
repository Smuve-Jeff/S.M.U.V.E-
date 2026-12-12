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
