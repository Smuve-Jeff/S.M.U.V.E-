import { TestBed } from "@angular/core/testing";
import { signal, type WritableSignal } from "@angular/core";
import { AudioEngineService } from "../services/audio-engine.service";
import { CollaborationService } from "../services/collaboration.service";
import { SocialNetworkingService } from "../services/social-networking.service";
import {
  LINK_MAX_BPM,
  LINK_MIN_BPM,
  LinkPhaseGrid,
  LinkPhaseService,
  clampLinkBpm,
  clampLinkQuantum,
} from "./link-phase.service";

class FakeSocket {
  connected = true;
}

describe("LinkPhaseGrid", () => {
  it("reports phase inside the quantum", () => {
    expect(LinkPhaseGrid.phaseAt(0, 120, 4)).toBe(0);
    expect(LinkPhaseGrid.phaseAt(500, 120, 4)).toBe(1);
    expect(LinkPhaseGrid.phaseAt(2_000, 120, 4)).toBe(0);
    expect(LinkPhaseGrid.phaseAt(2_500, 120, 4)).toBe(1);
  });

  it("wraps phase for negative time", () => {
    expect(LinkPhaseGrid.phaseAt(-500, 120, 4)).toBe(3);
  });

  it("uses the shortest signed error across the quantum boundary", () => {
    expect(LinkPhaseGrid.shortestError(3.9, 0.1, 4)).toBeCloseTo(0.2);
    expect(LinkPhaseGrid.shortestError(0.1, 3.9, 4)).toBeCloseTo(-0.2);
    expect(LinkPhaseGrid.shortestError(1, 2, 4)).toBe(1);
  });

  it("smoothes a correction instead of jumping", () => {
    expect(LinkPhaseGrid.correctedPhase(0, 1, 4, 0.5)).toBeCloseTo(0.5);
    expect(LinkPhaseGrid.correctedPhase(3.9, 0.1, 4, 0.5)).toBeCloseTo(0);
  });

  it("clamps tempo and quantum to the supported range", () => {
    expect(clampLinkBpm(10)).toBe(LINK_MIN_BPM);
    expect(clampLinkBpm(400)).toBe(LINK_MAX_BPM);
    expect(clampLinkQuantum(0)).toBe(1);
    expect(clampLinkQuantum(99)).toBe(16);
  });
});

describe("LinkPhaseService", () => {
  let service: LinkPhaseService;
  let socket: FakeSocket;
  let remoteHandler: ((payload: Record<string, unknown>) => void) | null;
  let session: WritableSignal<{ partyKey: string } | null>;
  let currentUserId: WritableSignal<string | null>;
  let engineTempo: WritableSignal<number>;
  let social: {
    getSocket: jest.Mock;
    onStudioLinkPhase: jest.Mock;
    emitStudioLinkPhase: jest.Mock;
  };
  let engine: { tempo: WritableSignal<number>; setTempo: jest.Mock };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(0);
    jest.spyOn(performance, "now").mockReturnValue(0);

    socket = new FakeSocket();
    remoteHandler = null;
    session = signal<{ partyKey: string } | null>({
      partyKey: "studio_test",
    });
    currentUserId = signal<string | null>("me");
    engineTempo = signal(120);
    social = {
      getSocket: jest.fn(() => socket),
      onStudioLinkPhase: jest.fn((handler) => {
        remoteHandler = handler;
        return () => {
          remoteHandler = null;
        };
      }),
      emitStudioLinkPhase: jest.fn(),
    };
    engine = {
      tempo: engineTempo,
      setTempo: jest.fn((bpm: number) => engineTempo.set(bpm)),
    };

    TestBed.configureTestingModule({
      providers: [
        LinkPhaseService,
        { provide: SocialNetworkingService, useValue: social },
        {
          provide: CollaborationService,
          useValue: {
            currentSession: session,
            currentUserId,
          },
        },
        { provide: AudioEngineService, useValue: engine },
      ],
    });
    service = TestBed.inject(LinkPhaseService);
  });

  afterEach(() => {
    service.disable();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("stays enabled but offline without a studio session", () => {
    session.set(null);

    service.enable();

    expect(service.enabled()).toBe(true);
    expect(service.status()).toBe("offline");
    expect(service.statusLabel()).toBe("NO SESSION");
  });

  it("setTempo updates the engine and the grid", () => {
    service.setTempo(140);

    expect(engine.setTempo).toHaveBeenCalledWith(140);
    expect(service.bpm()).toBe(140);
  });

  it("sends phase packets on the collaboration party key", () => {
    service.enable();

    expect(service.status()).toBe("waiting");
    jest.advanceTimersByTime(500);

    expect(social.emitStudioLinkPhase).toHaveBeenCalled();
    const packet = social.emitStudioLinkPhase.mock.calls[0][0];
    expect(packet.partyKey).toBe("studio_test");
    expect(packet.bpm).toBe(120);
    expect(packet.quantum).toBe(4);
    expect(packet.phase).toBeGreaterThanOrEqual(0);
    expect(packet.sentAt).toBe(0);
  });

  it("counts a remote peer and nudges phase toward it", () => {
    service.enable();
    expect(service.phaseAt(0)).toBe(0);

    remoteHandler?.({
      partyKey: "studio_test",
      bpm: 120,
      quantum: 4,
      phase: 2,
      sentAt: 0,
      fromUserId: "peer-1",
    });

    expect(service.peerCount()).toBe(1);
    expect(service.status()).toBe("synced");
    expect(service.phaseAt(0)).toBeGreaterThan(0);
  });

  it("ignores its own packet and malformed packets", () => {
    service.enable();

    remoteHandler?.({
      partyKey: "studio_test",
      bpm: 120,
      quantum: 4,
      phase: 1,
      sentAt: 0,
      fromUserId: "me",
    });
    remoteHandler?.({
      partyKey: "studio_other",
      bpm: 120,
      quantum: 4,
      phase: 1,
      sentAt: 0,
      fromUserId: "peer-1",
    });
    remoteHandler?.({
      partyKey: "studio_test",
      bpm: 999,
      quantum: 4,
      phase: 1,
      sentAt: 0,
      fromUserId: "peer-1",
    });

    expect(service.peerCount()).toBe(0);
    expect(service.status()).toBe("waiting");
  });

  it("resolves a bar waiter on the next grid boundary", () => {
    const perfNow = performance.now as unknown as jest.Mock;
    service.enable();
    const run = jest.fn();
    const cancel = jest.fn();

    // 120 BPM, 4-beat bar: phase 0 at t=0 → next boundary is 2000 ms.
    service.waitForBar(1, run, cancel);
    perfNow.mockReturnValue(1999);
    jest.advanceTimersByTime(100);
    expect(run).not.toHaveBeenCalled();

    perfNow.mockReturnValue(2001);
    jest.advanceTimersByTime(100);
    expect(run).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("cancels pending bar waiters when disabled", () => {
    service.enable();
    const run = jest.fn();
    const cancel = jest.fn();

    service.waitForBar(1, run, cancel);
    service.disable();

    expect(cancel).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(3_000);
    expect(run).not.toHaveBeenCalled();
  });

  it("follows a local engine tempo edit while the grid is on", () => {
    service.enable();
    TestBed.flushEffects();
    social.emitStudioLinkPhase.mockClear();

    engineTempo.set(132);
    TestBed.flushEffects();

    expect(service.bpm()).toBe(132);
    expect(social.emitStudioLinkPhase).toHaveBeenCalled();
    expect(social.emitStudioLinkPhase.mock.calls.at(-1)?.[0].bpm).toBe(132);
  });

  it("clears timers and listeners on disable", () => {
    service.enable();
    expect(remoteHandler).not.toBeNull();
    social.emitStudioLinkPhase.mockClear();

    service.disable();
    jest.advanceTimersByTime(1_000);

    expect(service.enabled()).toBe(false);
    expect(service.status()).toBe("off");
    expect(service.peerCount()).toBe(0);
    expect(remoteHandler).toBeNull();
    expect(social.emitStudioLinkPhase).not.toHaveBeenCalled();
  });
});
