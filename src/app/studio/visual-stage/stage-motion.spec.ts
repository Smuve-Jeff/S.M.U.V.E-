import {
  STAGE_PLAY_RADIUS,
  clampStagePosition,
  clampStagePose,
  STAGE_EXTRAPOLATION_SECONDS,
  defaultStagePose,
  extrapolateStagePose,
  interpolateStagePose,
  sanitizeStagePose,
  wrapStageAngle,
} from "./stage-motion";

describe("stage motion", () => {
  it("projects a walking peer a short, bounded way past its last packet", () => {
    const pose = { x: 0, z: 0, heading: Math.PI / 2, speed: 2, seq: 1 };
    const ahead = extrapolateStagePose(pose, 0.2);
    expect(ahead.x).toBeGreaterThan(0);
    expect(ahead.z).toBeCloseTo(0, 6);
    expect(ahead.seq).toBe(1);

    // A standing peer never drifts, and a long gap stays bounded.
    expect(
      extrapolateStagePose({ ...pose, speed: 0 }, 0.3),
    ).toEqual({ ...pose, speed: 0 });
    const capped = extrapolateStagePose(pose, 9);
    const atLimit = extrapolateStagePose(
      { ...pose, x: STAGE_PLAY_RADIUS - 0.01, z: 0, heading: 0 },
      9,
    );
    expect(Math.hypot(atLimit.x, atLimit.z)).toBeLessThanOrEqual(
      STAGE_PLAY_RADIUS,
    );
    expect(capped.x).toBeLessThanOrEqual(STAGE_PLAY_RADIUS);
    expect(STAGE_EXTRAPOLATION_SECONDS).toBeGreaterThan(0.18);
  });

  it("clamps a position onto the playable disc without changing direction", () => {
    const bounded = clampStagePosition(30, 40);
    expect(Math.hypot(bounded.x, bounded.z)).toBeCloseTo(STAGE_PLAY_RADIUS);
    expect(bounded.x / bounded.z).toBeCloseTo(30 / 40);
    expect(clampStagePosition(1, -2)).toEqual({ x: 1, z: -2 });
  });

  it("folds headings into [-π, π] and bounds speed", () => {
    expect(wrapStageAngle(Math.PI * 5)).toBeCloseTo(Math.PI);
    const pose = clampStagePose({
      x: 0,
      z: 0,
      heading: Math.PI * 7,
      speed: 99,
    });
    expect(pose.heading).toBeCloseTo(Math.PI);
    expect(pose.speed).toBe(4.5);
    expect(
      clampStagePose({ x: 0, z: 0, heading: 0, speed: Number.NaN }).speed,
    ).toBe(0);
  });

  it("rejects a hostile packet instead of trusting its coordinates", () => {
    expect(sanitizeStagePose(null)).toBeNull();
    expect(sanitizeStagePose({ x: 0, z: 0, heading: 0, speed: 0 })).toBeNull();
    expect(
      sanitizeStagePose({
        x: Number.NaN,
        z: 0,
        heading: 0,
        speed: 0,
        seq: 1,
      }),
    ).toBeNull();
    expect(
      sanitizeStagePose({ x: 0, z: 0, heading: 0, speed: 0, seq: 0 }),
    ).toBeNull();
    // A loose `Number(null)` or string coercion would turn these into 0.
    expect(
      sanitizeStagePose({ x: null, z: 0, heading: 0, speed: 0, seq: 1 }),
    ).toBeNull();
    expect(
      sanitizeStagePose({ x: "1", z: 0, heading: 0, speed: 0, seq: 1 }),
    ).toBeNull();
  });

  it("clamps valid values and only keeps known gestures", () => {
    const pose = sanitizeStagePose({
      x: 40,
      z: 0,
      heading: 9,
      speed: 99,
      seq: 7,
      gesture: "moonwalk",
      gestureSeq: 3.9,
      userId: "peer-1",
    });
    expect(pose).not.toBeNull();
    expect(pose!.x).toBeCloseTo(STAGE_PLAY_RADIUS);
    expect(pose!.z).toBe(0);
    expect(pose!.speed).toBe(4.5);
    expect(pose!.heading).toBeCloseTo(wrapStageAngle(9));
    expect(pose!.gesture).toBeUndefined();
    expect(pose!.gestureSeq).toBe(3);
    expect(pose!.userId).toBe("peer-1");
  });

  it("interpolates position and takes the shortest turn", () => {
    const from = {
      x: 0,
      z: 0,
      heading: 3,
      speed: 1,
      seq: 1,
    };
    const to = {
      x: 2,
      z: -4,
      heading: -3,
      speed: 3,
      seq: 2,
    };
    const halfway = interpolateStagePose(from, to, 0.5);
    expect(halfway.x).toBe(1);
    expect(halfway.z).toBe(-2);
    expect(halfway.speed).toBe(2);
    expect(Math.abs(halfway.heading)).toBeGreaterThan(3);
    expect(interpolateStagePose(from, to, 5).x).toBe(2);
  });

  it("gives each peer a deterministic fallback spot off-centre", () => {
    const first = defaultStagePose("peer-1");
    expect(defaultStagePose("peer-1")).toEqual(first);
    expect(Math.hypot(first.x, first.z)).toBeCloseTo(2.05);
    expect(first).not.toEqual(defaultStagePose("peer-2"));
  });
});
