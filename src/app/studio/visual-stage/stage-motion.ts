import { BASE_FLOOR_RADIUS } from "./stage-framing";
import {
  STAGE_MOVE_IDS,
  type StageMove,
  type StagePose,
} from "./stage-room.types";

/** How far from the centre an artist may stand. */
export const STAGE_PLAY_RADIUS = BASE_FLOOR_RADIUS - 0.4;
/** Normal walking speed, in stage units per second. */
export const STAGE_WALK_SPEED = 2.2;
/** Held-Shift jogging speed. */
export const STAGE_RUN_SPEED = 4.2;
/** The most the server will accept from any client. */
export const STAGE_MAX_SPEED = 4.5;
/** How long a peer takes to ease from one relayed pose to the next. */
export const STAGE_INTERPOLATION_SECONDS = 0.18;
/** Radius of the fallback ring used before an artist has moved. */
export const STAGE_DEFAULT_RADIUS = 2.05;

const TAU = Math.PI * 2;

/** Fold an angle into [-π, π] so interpolation never spins the long way. */
export function wrapStageAngle(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.atan2(Math.sin(value), Math.cos(value));
}

/** Keep a position on the playable disc, preserving its direction. */
export function clampStagePosition(
  x: number,
  z: number,
  radius = STAGE_PLAY_RADIUS,
): { x: number; z: number } {
  const safeX = Number.isFinite(x) ? x : 0;
  const safeZ = Number.isFinite(z) ? z : 0;
  const distance = Math.hypot(safeX, safeZ);
  const limit = Math.max(0, radius);
  if (distance <= limit || distance === 0) {
    return { x: safeX, z: safeZ };
  }
  const scale = limit / distance;
  return { x: safeX * scale, z: safeZ * scale };
}

export interface StagePoseInput {
  x: number;
  z: number;
  heading: number;
  speed: number;
}

/** Bound a locally produced pose to what the stage and server accept. */
export function clampStagePose(input: StagePoseInput): StagePoseInput {
  const position = clampStagePosition(input.x, input.z);
  const speed = Number.isFinite(input.speed)
    ? Math.max(0, Math.min(STAGE_MAX_SPEED, input.speed))
    : 0;
  return {
    x: position.x,
    z: position.z,
    heading: wrapStageAngle(input.heading),
    speed,
  };
}

/**
 * Validate a pose arriving over the socket. A bad coordinate, a missing
 * sequence or a non-finite number rejects the whole packet; valid values are
 * clamped rather than trusted.
 */
export function sanitizeStagePose(raw: unknown): StagePose | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const x = data.x;
  const z = data.z;
  const heading = data.heading;
  const speed = data.speed;
  const seq = data.seq;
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
  const bounded = clampStagePose({ x, z, heading, speed });
  const gesture = STAGE_MOVE_IDS.includes(data.gesture as StageMove)
    ? (data.gesture as StageMove)
    : undefined;
  const gestureSeq =
    typeof data.gestureSeq === "number" && Number.isFinite(data.gestureSeq)
      ? Math.max(0, Math.trunc(data.gestureSeq))
      : undefined;
  return {
    ...bounded,
    seq,
    gesture,
    gestureSeq,
    ts: typeof data.ts === "number" && Number.isFinite(data.ts) ? data.ts : undefined,
    userId:
      typeof data.userId === "string" && data.userId
        ? data.userId.slice(0, 80)
        : undefined,
    socketId:
      typeof data.socketId === "string" && data.socketId
        ? data.socketId.slice(0, 80)
        : undefined,
  };
}

/** Ease between two relayed poses along the shortest heading arc. */
export function interpolateStagePose(
  from: StagePose,
  to: StagePose,
  progress: number,
): StagePose {
  const t = Number.isFinite(progress)
    ? Math.max(0, Math.min(1, progress))
    : 0;
  const delta = wrapStageAngle(to.heading - from.heading);
  return {
    x: from.x + (to.x - from.x) * t,
    z: from.z + (to.z - from.z) * t,
    heading: wrapStageAngle(from.heading + delta * t),
    speed: from.speed + (to.speed - from.speed) * t,
    seq: to.seq,
    gesture: to.gesture,
    gestureSeq: to.gestureSeq,
  };
}

/** How far a peer may be projected past its last packet. */
export const STAGE_EXTRAPOLATION_SECONDS = 0.4;

/**
 * Project a peer a short way past its last packet.
 *
 * Relay arrives at ~8 Hz and the ease covers 0.18 s. When packets are late the
 * performer used to freeze at the target and then jump; a small, decaying
 * projection keeps a walk moving through the gap. It stops at the playable
 * edge and never invents motion for an artist who is standing still.
 */
export function extrapolateStagePose(
  pose: StagePose,
  ageSeconds: number,
): StagePose {
  const age = Number.isFinite(ageSeconds)
    ? Math.max(0, Math.min(STAGE_EXTRAPOLATION_SECONDS, ageSeconds))
    : 0;
  if (age <= 0 || pose.speed <= 0.05) return pose;
  const fade = 1 - age / STAGE_EXTRAPOLATION_SECONDS;
  const distance = pose.speed * age * Math.max(0.2, fade);
  const x = pose.x + Math.sin(pose.heading) * distance;
  const z = pose.z + Math.cos(pose.heading) * distance;
  const bounded = clampStagePosition(x, z);
  return { ...pose, x: bounded.x, z: bounded.z };
}

/**
 * A stable spot on the fallback ring for an artist who has not moved yet, so
 * early peers never pile up at the centre of the stage.
 */
export function defaultStagePose(userId: string): StagePose {
  let hash = 0;
  for (let index = 0; index < userId.length; index += 1) {
    hash = (hash * 31 + userId.charCodeAt(index)) >>> 0;
  }
  const angle = (hash % 360) * (Math.PI / 180);
  const x = Math.cos(angle) * STAGE_DEFAULT_RADIUS;
  const z = Math.sin(angle) * STAGE_DEFAULT_RADIUS;
  return {
    x,
    z,
    heading: Math.atan2(-x, -z),
    speed: 0,
    seq: 0,
  };
}

/** Whether a pose is actually walking, rather than swaying in place. */
export function isStagePoseMoving(pose: Pick<StagePose, "speed">): boolean {
  return pose.speed > 0.05;
}

/** Full turn in radians, exposed for callers that animate walk cycles. */
export const STAGE_TURN = TAU;
