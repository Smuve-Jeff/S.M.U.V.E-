import {
  Injectable,
  OnDestroy,
  computed,
  inject,
  signal,
} from "@angular/core";
import type { Socket } from "socket.io-client";
import { AudioEngineService } from "../services/audio-engine.service";
import { CollaborationService } from "../services/collaboration.service";
import { SocialNetworkingService } from "../services/social-networking.service";

export const LINK_MIN_BPM = 20;
export const LINK_MAX_BPM = 300;
export const LINK_MIN_QUANTUM = 1;
export const LINK_MAX_QUANTUM = 16;

export type LinkPhaseStatus = "off" | "offline" | "waiting" | "synced";

export interface StudioLinkPhasePacket {
  partyKey?: string;
  bpm?: number;
  quantum?: number;
  phase?: number;
  sentAt?: number;
  fromUserId?: string;
}

/** Clamp a tempo to the range the transport and engine accept. */
export function clampLinkBpm(value: unknown, fallback = 120): number {
  const bpm = Number(value);
  if (!Number.isFinite(bpm)) return fallback;
  return Math.max(LINK_MIN_BPM, Math.min(LINK_MAX_BPM, bpm));
}

/** Clamp a bar/beat quantum to a musically useful range. */
export function clampLinkQuantum(value: unknown, fallback = 4): number {
  const quantum = Number(value);
  if (!Number.isFinite(quantum)) return fallback;
  return Math.max(
    LINK_MIN_QUANTUM,
    Math.min(LINK_MAX_QUANTUM, Math.round(quantum)),
  );
}

/**
 * Pure phase-grid math for the Link-style transport sync.
 *
 * This is deliberately not the Ableton Link protocol. It is a small shared
 * phase grid: every peer reports where it is inside a bar, and the receiver
 * nudges its own phase toward the peer instead of jumping (which would click
 * audio and look like a glitch on the transport).
 */
export class LinkPhaseGrid {
  /** Phase inside `quantum` beats, in beats, always in [0, quantum). */
  static phaseAt(nowMs: number, bpm: number, quantum: number): number {
    const safeBpm = clampLinkBpm(bpm);
    const safeQuantum = clampLinkQuantum(quantum);
    const beatMs = 60_000 / safeBpm;
    const beats = Number.isFinite(nowMs) ? nowMs / beatMs : 0;
    return ((beats % safeQuantum) + safeQuantum) % safeQuantum;
  }

  /** Shortest signed distance from local phase to remote phase. */
  static shortestError(
    localPhase: number,
    remotePhase: number,
    quantum: number,
  ): number {
    const safeQuantum = clampLinkQuantum(quantum);
    const local = Number.isFinite(localPhase) ? localPhase : 0;
    const remote = Number.isFinite(remotePhase) ? remotePhase : 0;
    let error = (remote - local) % safeQuantum;
    if (error > safeQuantum / 2) error -= safeQuantum;
    if (error < -safeQuantum / 2) error += safeQuantum;
    return error;
  }

  /** One smoothed correction step toward the remote phase. */
  static correctedPhase(
    localPhase: number,
    remotePhase: number,
    quantum: number,
    strength = 0.15,
  ): number {
    const safeQuantum = clampLinkQuantum(quantum);
    const safeStrength = Number.isFinite(strength)
      ? Math.max(0, Math.min(1, strength))
      : 0.15;
    const error = LinkPhaseGrid.shortestError(
      localPhase,
      remotePhase,
      safeQuantum,
    );
    const next = localPhase + error * safeStrength;
    return ((next % safeQuantum) + safeQuantum) % safeQuantum;
  }
}

/**
 * Link-style network phase grid for the Studio transport.
 *
 * The grid rides the existing studio collaboration party socket. It is a
 * convenience sync for two phones or a phone and a browser in the same
 * session, not a replacement for Ableton Link's discovery and audio clock.
 */
@Injectable({ providedIn: "root" })
export class LinkPhaseService implements OnDestroy {
  private readonly social = inject(SocialNetworkingService);
  private readonly collaboration = inject(CollaborationService);
  private readonly engine = inject(AudioEngineService);

  readonly enabled = signal(false);
  readonly status = signal<LinkPhaseStatus>("off");
  readonly peerCount = signal(0);
  readonly phase = signal(0);
  readonly bpm = signal(120);
  readonly quantum = signal(4);

  readonly phasePercent = computed(() => {
    const q = this.quantum();
    const p = this.phase();
    if (!Number.isFinite(p) || q <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round((p / q) * 100)));
  });

  readonly statusLabel = computed(() => {
    switch (this.status()) {
      case "off":
        return "OFF";
      case "offline":
        return "NO SESSION";
      case "waiting":
        return "WAITING";
      case "synced": {
        const peers = this.peerCount();
        return `${peers} PEER${peers === 1 ? "" : "S"}`;
      }
    }
  });

  private socket: Socket | null = null;
  private detach: (() => void) | null = null;
  private uiTimer: ReturnType<typeof setInterval> | null = null;
  private sendTimer: ReturnType<typeof setInterval> | null = null;
  /** Phase offset in milliseconds, nudged by remote packets. */
  private offsetMs = 0;
  /** Last time each peer was heard, so stale peers leave the count. */
  private readonly peers = new Map<string, number>();

  ngOnDestroy(): void {
    this.disable();
  }

  /** Start the grid. Missing socket/session leaves it enabled but offline. */
  enable(): void {
    this.disable();
    this.enabled.set(true);
    this.bpm.set(clampLinkBpm(this.engine.tempo()));
    this.quantum.set(4);
    this.offsetMs = 0;
    this.bind();
  }

  /** Stop the grid and release every listener and timer. */
  disable(): void {
    this.stopTimers();
    this.detach?.();
    this.detach = null;
    this.socket = null;
    this.peers.clear();
    this.peerCount.set(0);
    this.phase.set(0);
    this.offsetMs = 0;
    this.enabled.set(false);
    this.status.set("off");
  }

  /** Change the shared tempo and restart the phase grid at the new beat. */
  setTempo(bpm: number): void {
    const next = clampLinkBpm(bpm);
    this.bpm.set(next);
    this.engine.setTempo(next);
    this.offsetMs = 0;
    this.tickPhase();
  }

  /** Current phase in beats, including the smoothed network offset. */
  phaseAt(nowMs: number): number {
    return LinkPhaseGrid.phaseAt(
      nowMs + this.offsetMs,
      this.bpm(),
      this.quantum(),
    );
  }

  private bind(): void {
    const socket = this.social.getSocket();
    const partyKey = this.partyKey();
    if (!socket || !partyKey || !socket.connected) {
      this.status.set("offline");
      return;
    }
    this.socket = socket;
    this.detach = this.social.onStudioLinkPhase((payload) =>
      this.handleRemote(payload),
    );
    this.status.set("waiting");
    this.startTimers();
    this.sendPhase();
  }

  private partyKey(): string | null {
    const session = this.collaboration.currentSession() as {
      partyKey?: string;
    } | null;
    return session?.partyKey ?? null;
  }

  private startTimers(): void {
    this.stopTimers();
    this.uiTimer = setInterval(() => this.tickPhase(), 100);
    this.sendTimer = setInterval(() => this.sendPhase(), 500);
  }

  private stopTimers(): void {
    if (this.uiTimer) clearInterval(this.uiTimer);
    if (this.sendTimer) clearInterval(this.sendTimer);
    this.uiTimer = null;
    this.sendTimer = null;
  }

  private tickPhase(): void {
    this.phase.set(this.phaseAt(performance.now()));
    const cutoff = Date.now() - 5_000;
    for (const [peerId, seenAt] of this.peers) {
      if (seenAt < cutoff) this.peers.delete(peerId);
    }
    this.peerCount.set(this.peers.size);
    if (this.peers.size > 0) {
      this.status.set("synced");
    } else if (this.status() === "synced") {
      this.status.set("waiting");
    }
  }

  private sendPhase(): void {
    const socket = this.socket;
    const partyKey = this.partyKey();
    if (!socket || !partyKey || !socket.connected) {
      if (this.status() !== "offline") this.status.set("offline");
      return;
    }
    const now = performance.now();
    this.social.emitStudioLinkPhase({
      partyKey,
      bpm: this.bpm(),
      quantum: this.quantum(),
      phase: this.phaseAt(now),
      sentAt: Date.now(),
    });
  }

  private handleRemote(payload: StudioLinkPhasePacket): void {
    if (!payload || typeof payload !== "object") return;
    const partyKey = this.partyKey();
    if (!partyKey || payload.partyKey !== partyKey) return;

    const bpm = Number(payload.bpm);
    const quantum = Number(payload.quantum);
    const phase = Number(payload.phase);
    const sentAt = Number(payload.sentAt);
    if (!Number.isFinite(bpm) || bpm < LINK_MIN_BPM || bpm > LINK_MAX_BPM) {
      return;
    }
    if (
      !Number.isFinite(quantum) ||
      quantum < LINK_MIN_QUANTUM ||
      quantum > LINK_MAX_QUANTUM
    ) {
      return;
    }
    if (!Number.isFinite(phase) || !Number.isFinite(sentAt)) return;

    const fromUserId =
      typeof payload.fromUserId === "string" ? payload.fromUserId : "";
    if (!fromUserId || fromUserId === this.collaboration.currentUserId()) {
      return;
    }

    const ageMs = Date.now() - sentAt;
    if (ageMs < -1_000 || ageMs > 30_000) return;

    const safeQuantum = clampLinkQuantum(quantum);
    const beatMs = 60_000 / clampLinkBpm(bpm);
    const remoteNow =
      ((phase + Math.max(0, ageMs) / beatMs) % safeQuantum + safeQuantum) %
      safeQuantum;
    const local = this.phaseAt(performance.now());
    const error = LinkPhaseGrid.shortestError(local, remoteNow, safeQuantum);
    this.offsetMs += error * beatMs * 0.15;

    this.peers.set(fromUserId, Date.now());
    this.peerCount.set(this.peers.size);
    this.status.set("synced");

    // A peer with a different tempo is the authority for the shared grid;
    // otherwise two devices would keep correcting phase against different
    // beat lengths and never settle.
    if (Math.abs(this.bpm() - bpm) > 0.05) {
      this.bpm.set(clampLinkBpm(bpm));
      this.engine.setTempo(clampLinkBpm(bpm));
      this.offsetMs = 0;
    }
    this.tickPhase();
  }
}
