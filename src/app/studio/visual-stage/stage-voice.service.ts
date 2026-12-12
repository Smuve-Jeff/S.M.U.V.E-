import { Injectable, OnDestroy, inject, signal } from "@angular/core";
import { SocialNetworkingService } from "../../services/social-networking.service";
import type { StageVoiceEvent } from "./stage-room.types";

/**
 * Room voice for the live stage.
 *
 * A small opt-in WebRTC mesh: one peer connection per voice-enabled tab, with
 * the socket used only for offers, answers and ICE candidates. No audio ever
 * touches the server.
 *
 * The tab that joins last creates the offers. That single rule prevents both
 * sides of a pair from offering at the same moment, which is the classic
 * "glare" collision that leaves one peer connection half-open.
 *
 * Nothing here throws at the user: a missing microphone, a denied permission
 * or an unsupported browser becomes a readable error and an off switch.
 */

/** Public STUN is enough to connect two tabs on ordinary home networks. */
const ICE_SERVERS: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

/** Bound on a relayed SDP so a hostile peer cannot flood the socket. */
const MAX_SDP_LENGTH = 64_000;
/** How long to wait for the server to admit this tab to the voice mesh. */
const JOIN_TIMEOUT_MS = 6_000;

const MIC_UNAVAILABLE =
  "VOICE NEEDS A SECURE CONNECTION AND MIC PERMISSION";
const MIC_DENIED = "MIC PERMISSION WAS DENIED";
const VOICE_FAILED = "VOICE CONNECTION FAILED";
const VOICE_REFUSED = "THE ROOM DID NOT ACCEPT VOICE";

interface VoicePeer {
  connection: RTCPeerConnection;
  audio: HTMLAudioElement | null;
  remoteStream: MediaStream | null;
  /** Candidates that arrived before the remote description. */
  pendingCandidates: RTCIceCandidateInit[];
  hasRemoteDescription: boolean;
}

interface VoiceSignal {
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

@Injectable({ providedIn: "root" })
export class StageVoiceService implements OnDestroy {
  private readonly social = inject(SocialNetworkingService);

  /** True while the microphone is live and the mesh is joined. */
  readonly enabled = signal(false);
  /** Number of connected voice peers, not counting this tab. */
  readonly peers = signal(0);
  /** Readable failure text; empty while all is well. */
  readonly error = signal("");
  /** True when this tab's microphone is muted locally. */
  readonly muted = signal(false);
  /** True between the permission prompt and the joined mesh. */
  readonly busy = signal(false);

  private localStream: MediaStream | null = null;
  private socketId = "";
  private unsubscribe: (() => void) | null = null;
  private readonly connections = new Map<string, VoicePeer>();
  /**
   * Increments on every enable and disable. An ack or event from an older
   * session must not recreate a mesh the user already switched off.
   */
  private session = 0;

  /** Ask for the microphone, join the voice mesh and connect to each peer. */
  async enable(): Promise<void> {
    if (this.enabled() || this.busy()) return;
    if (!this.browserSupportsVoice()) {
      this.error.set(MIC_UNAVAILABLE);
      return;
    }

    const session = ++this.session;
    this.busy.set(true);
    this.error.set("");
    this.muted.set(false);

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      if (this.session !== session) return;
      this.busy.set(false);
      this.error.set(this.microphoneError(error));
      return;
    }

    // The user may have switched voice off while the permission prompt was
    // open; stop the fresh tracks instead of leaving a live microphone.
    if (this.session !== session) {
      this.stopStream(stream);
      return;
    }

    this.localStream = stream;
    // Subscribe before joining so an offer from an artist already in the mesh
    // cannot arrive before this tab is listening.
    this.unsubscribe = this.social.subscribeStageVoice((event) =>
      this.receive(event),
    );

    const joined = await this.requestJoin(session);
    if (!joined) {
      // Keep the reason the join failed; teardown clears healthy state only.
      const reason = this.error();
      this.teardown({ notify: false, keepError: true });
      if (reason) this.error.set(reason);
      return;
    }

    this.enabled.set(true);
    this.busy.set(false);
    this.updatePeerCount();
  }

  /** Leave the mesh, stop the microphone and close every connection. */
  disable(): void {
    const wasActive = this.enabled() || this.busy();
    this.session += 1;
    this.teardown({ notify: wasActive });
  }

  /** Mute or unmute the local microphone without leaving the mesh. */
  toggleMute(): void {
    const track = this.localStream?.getAudioTracks()[0];
    if (!track) return;
    const next = !this.muted();
    track.enabled = !next;
    this.muted.set(next);
  }

  ngOnDestroy(): void {
    this.session += 1;
    this.teardown({ notify: true });
  }

  private browserSupportsVoice(): boolean {
    return (
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof RTCPeerConnection === "function"
    );
  }

  private microphoneError(error: unknown): string {
    const name =
      error && typeof error === "object" && "name" in error
        ? String((error as { name?: unknown }).name)
        : "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      return MIC_DENIED;
    }
    if (name === "NotFoundError" || name === "OverconstrainedError") {
      return "NO MICROPHONE WAS FOUND";
    }
    return "THE MICROPHONE COULD NOT BE OPENED";
  }

  /**
   * Ask the server to add this tab to the voice mesh. Resolves false when the
   * room refuses or does not answer in time.
   */
  private async requestJoin(session: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), JOIN_TIMEOUT_MS);

      this.social.sendStageVoiceJoin((result) => {
        if (this.session !== session) {
          finish(false);
          return;
        }
        if (!result?.ok || !result.socketId) {
          this.error.set(VOICE_REFUSED);
          finish(false);
          return;
        }
        this.socketId = result.socketId;
        // Every artist already in the mesh gets one offer from this joiner.
        const peers = Array.isArray(result.peers)
          ? result.peers.filter(
              (id): id is string => typeof id === "string" && Boolean(id),
            )
          : [];
        void Promise.allSettled(
          peers.map((peerId) => this.offerTo(peerId, session)),
        ).then(() => finish(true));
      });
    });
  }

  /** Create the connection for a peer, once, and return it. */
  private connectionFor(peerId: string): VoicePeer | null {
    const existing = this.connections.get(peerId);
    if (existing) return existing;
    if (!peerId || peerId === this.socketId) return null;

    let connection: RTCPeerConnection;
    try {
      connection = new RTCPeerConnection(ICE_SERVERS);
    } catch {
      this.error.set(VOICE_FAILED);
      return null;
    }

    const peer: VoicePeer = {
      connection,
      audio: null,
      remoteStream: null,
      pendingCandidates: [],
      hasRemoteDescription: false,
    };
    this.connections.set(peerId, peer);

    for (const track of this.localStream?.getTracks() ?? []) {
      try {
        connection.addTrack(track, this.localStream as MediaStream);
      } catch {
        /* A browser that refuses one track still connects the rest. */
      }
    }

    connection.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.social.sendStageVoiceSignal(peerId, {
        candidate: event.candidate.toJSON
          ? event.candidate.toJSON()
          : event.candidate,
      });
    };

    connection.ontrack = (event) => {
      const stream =
        event.streams?.[0] ??
        peer.remoteStream ??
        (typeof MediaStream === "function" ? new MediaStream() : null);
      if (!stream) return;
      if (!event.streams?.[0] && typeof stream.addTrack === "function") {
        stream.addTrack(event.track);
      }
      peer.remoteStream = stream;
      if (!peer.audio) peer.audio = this.createAudio(stream);
      else peer.audio.srcObject = stream;
    };

    connection.onconnectionstatechange = () => {
      if (connection.connectionState === "failed") {
        this.closePeer(peerId);
        this.error.set(VOICE_FAILED);
      }
    };

    this.updatePeerCount();
    return peer;
  }

  private async offerTo(peerId: string, session: number): Promise<void> {
    const peer = this.connectionFor(peerId);
    if (!peer) return;
    try {
      const offer = await peer.connection.createOffer({
        offerToReceiveAudio: true,
      });
      if (this.session !== session) return;
      await peer.connection.setLocalDescription(offer);
      this.social.sendStageVoiceSignal(peerId, {
        description: peer.connection.localDescription ?? offer,
      });
    } catch {
      this.closePeer(peerId);
      this.error.set(VOICE_FAILED);
    }
  }

  private async answerTo(peerId: string, description: RTCSessionDescriptionInit): Promise<void> {
    const peer = this.connectionFor(peerId);
    if (!peer) return;
    const session = this.session;
    try {
      await peer.connection.setRemoteDescription(description);
      peer.hasRemoteDescription = true;
      await this.flushCandidates(peer);
      if (this.session !== session) return;
      const answer = await peer.connection.createAnswer();
      await peer.connection.setLocalDescription(answer);
      this.social.sendStageVoiceSignal(peerId, {
        description: peer.connection.localDescription ?? answer,
      });
    } catch {
      this.closePeer(peerId);
      this.error.set(VOICE_FAILED);
    }
  }

  private receive(event: StageVoiceEvent): void {
    if (!event || typeof event !== "object" || !this.enabled()) return;
    if (event.kind === "joined") {
      // The newcomer offers; this tab only prepares the connection so an
      // offer that arrives right after has somewhere to land.
      if (event.socketId !== this.socketId) this.connectionFor(event.socketId);
      return;
    }
    if (event.kind === "left") {
      this.closePeer(event.socketId);
      return;
    }
    if (event.kind !== "signal") return;
    if (!event.fromSocketId || event.fromSocketId === this.socketId) return;
    const signal = this.readSignal(event.signal);
    if (!signal) return;
    if (signal.description) {
      if (signal.description.type === "offer") {
        void this.answerTo(event.fromSocketId, signal.description);
      } else if (signal.description.type === "answer") {
        const peer = this.connections.get(event.fromSocketId);
        if (!peer) return;
        void peer.connection
          .setRemoteDescription(signal.description)
          .then(async () => {
            peer.hasRemoteDescription = true;
            await this.flushCandidates(peer);
          })
          .catch(() => {
            this.closePeer(event.fromSocketId);
            this.error.set(VOICE_FAILED);
          });
      }
      return;
    }
    if (!signal.candidate) return;
    const peer = this.connections.get(event.fromSocketId);
    if (!peer) return;
    if (!peer.hasRemoteDescription) {
      peer.pendingCandidates.push(signal.candidate);
      return;
    }
    void peer.connection.addIceCandidate(signal.candidate).catch(() => {
      /* A candidate for a connection that already closed is harmless. */
    });
  }

  /** Accept only a well-formed description or candidate. */
  private readSignal(raw: unknown): VoiceSignal | null {
    if (!raw || typeof raw !== "object") return null;
    const signal = raw as { description?: unknown; candidate?: unknown };
    if (signal.description && typeof signal.description === "object") {
      const description = signal.description as {
        type?: unknown;
        sdp?: unknown;
      };
      if (description.type !== "offer" && description.type !== "answer") {
        return null;
      }
      if (typeof description.sdp !== "string") return null;
      const sdp = description.sdp.slice(0, MAX_SDP_LENGTH);
      return { description: { type: description.type, sdp } };
    }
    if (signal.candidate && typeof signal.candidate === "object") {
      const candidate = signal.candidate as { candidate?: unknown };
      if (typeof candidate.candidate !== "string") return null;
      return { candidate: signal.candidate as RTCIceCandidateInit };
    }
    return null;
  }

  private async flushCandidates(peer: VoicePeer): Promise<void> {
    const queued = peer.pendingCandidates.splice(0);
    for (const candidate of queued) {
      try {
        await peer.connection.addIceCandidate(candidate);
      } catch {
        /* A stale candidate does not break the connection. */
      }
    }
  }

  private createAudio(stream: MediaStream): HTMLAudioElement | null {
    if (typeof document === "undefined") return null;
    const audio = document.createElement("audio");
    audio.autoplay = true;
    audio.setAttribute("playsinline", "");
    audio.srcObject = stream;
    audio.style.display = "none";
    // Safari needs the element in the document to play remote audio in some
    // versions; it stays invisible and is removed when the peer leaves.
    document.body?.appendChild(audio);
    return audio;
  }

  private closePeer(peerId: string): void {
    const peer = this.connections.get(peerId);
    if (!peer) return;
    this.connections.delete(peerId);
    try {
      peer.connection.onicecandidate = null;
      peer.connection.ontrack = null;
      peer.connection.onconnectionstatechange = null;
      peer.connection.close();
    } catch {
      /* Closing an already closed connection is fine. */
    }
    if (peer.audio) {
      peer.audio.pause();
      peer.audio.srcObject = null;
      peer.audio.remove();
    }
    this.updatePeerCount();
  }

  private updatePeerCount(): void {
    this.peers.set(this.connections.size);
  }

  private stopStream(stream: MediaStream | null): void {
    for (const track of stream?.getTracks() ?? []) {
      try {
        track.stop();
      } catch {
        /* Stopping a stopped track is harmless. */
      }
    }
  }

  /** Close everything. `notify` tells the server this tab left the mesh. */
  private teardown(options: { notify: boolean; keepError?: boolean }): void {
    if (options.notify) this.social.sendStageVoiceLeave();
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const peerId of [...this.connections.keys()]) this.closePeer(peerId);
    this.stopStream(this.localStream);
    this.localStream = null;
    this.socketId = "";
    this.connections.clear();
    this.enabled.set(false);
    this.busy.set(false);
    this.muted.set(false);
    this.peers.set(0);
    if (!options.keepError) this.error.set("");
  }
}
