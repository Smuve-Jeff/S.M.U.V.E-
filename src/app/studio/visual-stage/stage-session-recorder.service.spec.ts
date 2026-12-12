import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { SocialNetworkingService } from "../../services/social-networking.service";
import { DEFAULT_AVATAR_DESIGN } from "./avatar-design";
import { StageRoomService } from "./stage-room.service";
import { StageSessionRecorderService } from "./stage-session-recorder.service";
import type { StageRemoteArtist } from "./stage-room.types";

describe("StageSessionRecorderService", () => {
  const joined = signal(true);
  const roomId = signal("neon-lab");
  const artists = signal<StageRemoteArtist[]>([]);
  const roomMessages = signal<any[]>([]);

  const room = { joined, roomId, artists };
  const social = { roomMessages };

  let service: StageSessionRecorderService;

  const artist = (
    x: number,
    overrides: Partial<StageRemoteArtist> = {},
  ): StageRemoteArtist => ({
    userId: "peer-1",
    artistName: "KAI",
    design: DEFAULT_AVATAR_DESIGN,
    gesture: "wave",
    gestureSeq: 1,
    mood: "groove",
    hosting: false,
    lastSeen: Date.now(),
    pose: { x, z: 0, heading: 0, speed: 1, seq: 1 },
    ...overrides,
  });

  beforeEach(() => {
    jest.useFakeTimers();
    joined.set(true);
    roomId.set("neon-lab");
    artists.set([]);
    roomMessages.set([]);
    TestBed.configureTestingModule({
      providers: [
        StageSessionRecorderService,
        { provide: StageRoomService, useValue: room },
        { provide: SocialNetworkingService, useValue: social },
      ],
    });
    service = TestBed.inject(StageSessionRecorderService);
  });

  afterEach(() => {
    service.endReplay();
    jest.useRealTimers();
  });

  it("samples the roster while joined and stops when the room is left", () => {
    artists.set([artist(0)]);
    expect(service.start()).toBe(true);
    expect(service.recording()).toBe(true);

    jest.advanceTimersByTime(600);
    expect(service.frameCount()).toBe(3);

    joined.set(false);
    jest.advanceTimersByTime(200);

    expect(service.recording()).toBe(false);
    expect(service.hasRecording()).toBe(true);
    expect(service.durationMs()).toBe(600);
    expect(service.replayMessage()).toContain("RECORDED 3 FRAMES");
  });

  it("will not start outside a room", () => {
    joined.set(false);
    expect(service.start()).toBe(false);
    expect(service.recording()).toBe(false);
    expect(service.replayMessage()).toContain("JOIN A ROOM");
  });

  it("stops itself at the ten minute cap instead of growing forever", () => {
    artists.set([artist(0)]);
    service.start();
    jest.advanceTimersByTime(10 * 60 * 1_000 + 400);

    expect(service.recording()).toBe(false);
    expect(service.frameCount()).toBeLessThanOrEqual(4_000);
    expect(service.frameCount()).toBeGreaterThan(2_000);
  });

  it("exports a versioned JSON file with frames and de-duplicated chat", async () => {
    artists.set([artist(0)]);
    roomMessages.set([
      {
        roomId: "neon-lab",
        fromUserId: "peer-1",
        fromUserName: "KAI",
        message: "hello",
        timestamp: 1000,
      },
    ]);
    const createObjectURL = jest.fn(() => "blob:stage");
    const revokeObjectURL = jest.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
    });
    const click = jest
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    service.start();
    // The same chat line is visible on both samples; it must be recorded once.
    jest.advanceTimersByTime(400);
    service.stop();
    service.exportRecording();

    expect(click).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    const parsed = JSON.parse(text);
    expect(parsed.version).toBe(1);
    expect(parsed.roomId).toBe("neon-lab");
    expect(parsed.frames).toHaveLength(2);
    expect(parsed.messages).toHaveLength(1);
    expect(parsed.messages[0].message).toBe("hello");
    click.mockRestore();
  });

  it("interpolates a replayed pose and loops at the end", () => {
    artists.set([artist(0)]);
    service.start();
    jest.advanceTimersByTime(200);
    artists.set([artist(2)]);
    jest.advanceTimersByTime(200);
    service.stop();
    expect(service.replayDurationMs()).toBe(400);

    expect(service.beginReplay()).toBe(true);
    expect(service.replayRunning()).toBe(true);

    expect(service.poseAt("peer-1", 300)?.x).toBeCloseTo(1, 5);
    expect(service.poseAt("peer-1", 399)?.x).toBeCloseTo(1.99, 5);
    // Past the end it wraps to the start of the recording.
    expect(service.poseAt("peer-1", 440)?.x).toBeCloseTo(0, 5);
    expect(service.poseAt("peer-1", -50)?.x).toBeCloseTo(0, 5);
    expect(service.poseAt("missing", 300)).toBeNull();

    service.endReplay();
    expect(service.replayRunning()).toBe(false);
  });

  it("refuses to replay without a recording", () => {
    expect(service.beginReplay()).toBe(false);
    expect(service.replayRunning()).toBe(false);
    expect(service.replayMessage()).toContain("NOTHING TO REPLAY");
  });
});
