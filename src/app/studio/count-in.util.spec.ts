import {
  countInBeatSeconds,
  countInBeats,
  countInDurationSeconds,
  countInPlan,
} from "./count-in.util";

describe("count-in timing", () => {
  it("gives a one-bar count-in four beats", () => {
    expect(countInBeats(1)).toBe(4);
    expect(countInBeats(2)).toBe(8);
  });

  it("clamps to a usable bar count", () => {
    expect(countInBeats(0)).toBe(4);
    expect(countInBeats(Number.NaN)).toBe(4);
    expect(countInBeats(99)).toBe(16);
  });

  it("follows the tempo", () => {
    expect(countInBeatSeconds(120)).toBeCloseTo(0.5, 6);
    expect(countInDurationSeconds(1, 120)).toBeCloseTo(2, 6);
    expect(countInDurationSeconds(1, 60)).toBeCloseTo(4, 6);
  });

  it("falls back to 120 BPM for an unusable tempo", () => {
    expect(countInBeatSeconds(0)).toBeCloseTo(0.5, 6);
    expect(countInDurationSeconds(1, Number.NaN)).toBeCloseTo(2, 6);
  });

  it("follows a 3/4 meter", () => {
    expect(countInPlan(1, 120, { beats: 3, unit: 4 })).toEqual({
      beats: 3,
      beatSeconds: 0.5,
      totalSeconds: 1.5,
    });
  });

  it("counts eighth-note beats in 6/8", () => {
    expect(countInPlan(1, 120, { beats: 6, unit: 8 })).toEqual({
      beats: 6,
      beatSeconds: 0.25,
      totalSeconds: 1.5,
    });
  });

  it("uses the meter beat count and unit in the helpers", () => {
    expect(countInBeats(1, 3)).toBe(3);
    expect(countInBeatSeconds(120, 8)).toBeCloseTo(0.25, 6);
    expect(countInDurationSeconds(1, 60, 7, 8)).toBeCloseTo(3.5, 6);
  });

  it("falls back to 4/4 for an unusable meter", () => {
    expect(countInPlan(1, 120, { beats: 0, unit: 3 })).toEqual({
      beats: 4,
      beatSeconds: 0.5,
      totalSeconds: 2,
    });
  });
});
