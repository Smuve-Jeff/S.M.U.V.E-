import {
  LIVE_PERFORMANCE_PREFS_KEY,
  parseLivePerformancePrefs,
  serializeLivePerformancePrefs,
  type LivePerformancePrefs,
} from "./live-performance-prefs";

describe("live performance prefs", () => {
  const full: LivePerformancePrefs = {
    scaleLock: true,
    noteRepeat: true,
  };

  it("round-trips both opt-ins and stores the format version", () => {
    const raw = serializeLivePerformancePrefs(full);
    expect(JSON.parse(raw)).toEqual({ v: 1, scaleLock: true, noteRepeat: true });
    expect(parseLivePerformancePrefs(raw)).toEqual(full);
    expect(
      parseLivePerformancePrefs(
        serializeLivePerformancePrefs({ scaleLock: false, noteRepeat: false }),
      ),
    ).toEqual({ scaleLock: false, noteRepeat: false });
  });

  it("returns nothing for absent or unreadable records", () => {
    expect(parseLivePerformancePrefs(null)).toEqual({});
    expect(parseLivePerformancePrefs("")).toEqual({});
    expect(parseLivePerformancePrefs("{not json")).toEqual({});
    expect(parseLivePerformancePrefs("42")).toEqual({});
    expect(parseLivePerformancePrefs("null")).toEqual({});
  });

  it("keeps valid fields and drops invalid ones", () => {
    expect(
      parseLivePerformancePrefs(
        JSON.stringify({ scaleLock: "yes", noteRepeat: true }),
      ),
    ).toEqual({ noteRepeat: true });
    expect(
      parseLivePerformancePrefs(
        JSON.stringify({ scaleLock: true, noteRepeat: 1 }),
      ),
    ).toEqual({ scaleLock: true });
  });

  it("uses a stable storage key", () => {
    expect(LIVE_PERFORMANCE_PREFS_KEY).toBe(
      "smuve_studio_live_performance_prefs",
    );
  });
});
