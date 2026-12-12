import { TestBed } from "@angular/core/testing";
import { SocialNetworkingService } from "../../services/social-networking.service";
import { StageVoiceService } from "./stage-voice.service";
import type { StageVoiceEvent } from "./stage-room.types";

/** Minimal WebRTC fake: enough to follow the offer/answer/candidate flow. */
class FakePeerConnection {
  static instances: FakePeerConnection[] = [];

  onicecandidate: ((event: { candidate: unknown }) => void) | null = null;
  ontrack: ((event: { track: unknown; streams: unknown[] }) => void) | null =
    null;
  onconnectionstatechange: (() => void) | null = null;
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  connectionState = "new";
  addedTracks: unknown[] = [];
  candidates: unknown[] = [];
  closed = false;

  constructor(readonly configuration: unknown) {
    FakePeerConnection.instances.push(this);
  }

  addTrack(track: unknown): void {
    this.addedTracks.push(track);
  }

  async createOffer(): Promise<{ type: string; sdp: string }> {
    return { type: "offer", sdp: "offer-sdp" };
  }

  async createAnswer(): Promise<{ type: string; sdp: string }> {
    return { type: "answer", sdp: "answer-sdp" };
  }

  async setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description;
  }

  async setRemoteDescription(description: { type: string; sdp: string }) {
    this.remoteDescription = description;
  }

  async addIceCandidate(candidate: unknown): Promise<void> {
    this.candidates.push(candidate);
  }

  close(): void {
    this.closed = true;
    this.connectionState = "closed";
  }
}

/** A stream fake with the two stop/iterate methods the service needs. */
const makeStream = (): MediaStream => {
  const track = {
    kind: "audio",
    enabled: true,
    stop: jest.fn(),
  };
  return {
    getTracks: () => [track],
    getAudioTracks: () => [track],
    addTrack: jest.fn(),
  } as unknown as MediaStream;
};

describe("StageVoiceService", () => {
  const originalPeerConnection = (globalThis as any).RTCPeerConnection;
  const originalMediaStream = (globalThis as any).MediaStream;
  const originalMediaDevices = navigator.mediaDevices;

  let voiceHandler: ((event: StageVoiceEvent) => void) | null = null;
  let stream: MediaStream;
  const getUserMedia = jest.fn();

  const social = {
    sendStageVoiceJoin: jest.fn(
      (ack?: (result: {
        ok?: boolean;
        socketId?: string;
        peers?: string[];
      }) => void) => ack?.({ ok: true, socketId: "me", peers: ["peer-a", "peer-b"] }),
    ),
    sendStageVoiceLeave: jest.fn(),
    sendStageVoiceSignal: jest.fn(),
    subscribeStageVoice: jest.fn(
      (handler: (event: StageVoiceEvent) => void) => {
        voiceHandler = handler;
        return () => {
          voiceHandler = null;
        };
      },
    ),
  };

  const flush = async (): Promise<void> => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  };

  let service: StageVoiceService;

  beforeEach(() => {
    jest.clearAllMocks();
    FakePeerConnection.instances = [];
    voiceHandler = null;
    stream = makeStream();
    getUserMedia.mockResolvedValue(stream);

    (globalThis as any).RTCPeerConnection = FakePeerConnection;
    (globalThis as any).MediaStream = class {
      tracks: unknown[] = [];
      addTrack(track: unknown) {
        this.tracks.push(track);
      }
    };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });

    TestBed.configureTestingModule({
      providers: [
        StageVoiceService,
        { provide: SocialNetworkingService, useValue: social },
      ],
    });
    service = TestBed.inject(StageVoiceService);
  });

  afterEach(() => {
    service.ngOnDestroy();
    (globalThis as any).RTCPeerConnection = originalPeerConnection;
    (globalThis as any).MediaStream = originalMediaStream;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  it("opens the mic and offers to every artist already in the mesh", async () => {
    await service.enable();

    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    expect(service.enabled()).toBe(true);
    expect(service.busy()).toBe(false);
    expect(service.error()).toBe("");
    expect(service.peers()).toBe(2);
    expect(FakePeerConnection.instances).toHaveLength(2);
    for (const connection of FakePeerConnection.instances) {
      expect(connection.addedTracks).toHaveLength(1);
    }
    // The joiner is the one that offers.
    const offers = social.sendStageVoiceSignal.mock.calls.filter(
      ([, signal]) => signal?.description?.type === "offer",
    );
    expect(offers).toHaveLength(2);
    expect(offers.map(([peerId]) => peerId).sort()).toEqual([
      "peer-a",
      "peer-b",
    ]);
  });

  it("answers an offer from an artist already in the mesh", async () => {
    await service.enable();
    social.sendStageVoiceSignal.mockClear();

    voiceHandler?.({
      kind: "signal",
      fromSocketId: "peer-a",
      signal: { description: { type: "offer", sdp: "remote-offer" } },
    });
    await flush();

    const answer = social.sendStageVoiceSignal.mock.calls.find(
      ([peerId, signal]) =>
        peerId === "peer-a" && signal?.description?.type === "answer",
    );
    expect(answer).toBeDefined();
    const connection = FakePeerConnection.instances.find(
      (entry) => entry.remoteDescription?.sdp === "remote-offer",
    );
    expect(connection).toBeDefined();
  });

  it("relays an ICE candidate to the peer that sent it", async () => {
    await service.enable();
    social.sendStageVoiceSignal.mockClear();

    // The answer lands first, as on a real connection; only then can a
    // candidate be applied to the remote description.
    voiceHandler?.({
      kind: "signal",
      fromSocketId: "peer-a",
      signal: { description: { type: "answer", sdp: "remote-answer" } },
    });
    await flush();
    voiceHandler?.({
      kind: "signal",
      fromSocketId: "peer-a",
      signal: { candidate: { candidate: "candidate:1", sdpMid: "0" } },
    });
    await flush();

    const connection = FakePeerConnection.instances.find(
      (entry) => entry.remoteDescription?.sdp === "remote-answer",
    );
    expect(connection?.candidates).toEqual([
      expect.objectContaining({ candidate: "candidate:1" }),
    ]);
  });

  it("holds a candidate that arrives before the remote description", async () => {
    await service.enable();

    // Some networks deliver the candidate before the answer. It must be kept
    // and applied later, not dropped and not applied early.
    voiceHandler?.({
      kind: "signal",
      fromSocketId: "peer-a",
      signal: { candidate: { candidate: "early", sdpMid: "0" } },
    });
    await flush();
    const connection = FakePeerConnection.instances[0];
    expect(connection.candidates).toEqual([]);

    voiceHandler?.({
      kind: "signal",
      fromSocketId: "peer-a",
      signal: { description: { type: "answer", sdp: "late-answer" } },
    });
    await flush();
    expect(connection.candidates).toEqual([
      expect.objectContaining({ candidate: "early" }),
    ]);
  });

  it("forwards a local ICE candidate through the socket", async () => {
    await service.enable();
    social.sendStageVoiceSignal.mockClear();

    const connection = FakePeerConnection.instances[0];
    connection.onicecandidate?.({
      candidate: { candidate: "local", toJSON: () => ({ candidate: "local" }) },
    });

    expect(social.sendStageVoiceSignal).toHaveBeenCalledWith(
      expect.any(String),
      { candidate: { candidate: "local" } },
    );
  });

  it("ignores a malformed signal instead of throwing", async () => {
    await service.enable();
    social.sendStageVoiceSignal.mockClear();

    expect(() =>
      voiceHandler?.({
        kind: "signal",
        fromSocketId: "peer-a",
        signal: { description: { type: "hack", sdp: 42 } },
      }),
    ).not.toThrow();
    await flush();
    expect(social.sendStageVoiceSignal).not.toHaveBeenCalled();
  });

  it("closes the mic, the connections and the mesh on disable", async () => {
    await service.enable();
    const tracks = stream.getTracks();
    const connections = [...FakePeerConnection.instances];

    service.disable();

    expect(social.sendStageVoiceLeave).toHaveBeenCalled();
    expect(service.enabled()).toBe(false);
    expect(service.peers()).toBe(0);
    for (const track of tracks) expect(track.stop).toHaveBeenCalled();
    for (const connection of connections) expect(connection.closed).toBe(true);
  });

  it("reports a denied microphone and stays off", async () => {
    const denied = Object.assign(new Error("denied"), {
      name: "NotAllowedError",
    });
    getUserMedia.mockRejectedValueOnce(denied);

    await service.enable();

    expect(service.enabled()).toBe(false);
    expect(service.busy()).toBe(false);
    expect(service.error()).toContain("MIC PERMISSION");
    expect(social.sendStageVoiceJoin).not.toHaveBeenCalled();
  });

  it("fails clearly when the browser has no microphone API", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: undefined,
    });

    await service.enable();

    expect(service.enabled()).toBe(false);
    expect(service.error()).toContain("SECURE CONNECTION");
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("does not open a second mesh when enable is called twice", async () => {
    await service.enable();
    await service.enable();

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(social.sendStageVoiceJoin).toHaveBeenCalledTimes(1);
  });

  it("mutes the local microphone without leaving the mesh", async () => {
    await service.enable();
    const track = stream.getAudioTracks()[0] as MediaStreamTrack & {
      enabled: boolean;
    };

    service.toggleMute();
    expect(service.muted()).toBe(true);
    expect(track.enabled).toBe(false);

    service.toggleMute();
    expect(service.muted()).toBe(false);
    expect(track.enabled).toBe(true);
    expect(service.enabled()).toBe(true);
  });
});
