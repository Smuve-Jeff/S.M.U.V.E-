import type { TrackModel } from "../services/music-manager.service";
import {
  buildFrozenTrack,
  frozenClipBars,
  isTrackFrozen,
  restoreFrozenTrack,
} from "./track-freeze.util";

function makeTrack(overrides: Partial<TrackModel> = {}): TrackModel {
  return {
    id: "track_1",
    name: "Bass",
    type: "midi",
    instrumentId: "subtractive-elite",
    muted: false,
    soloed: false,
    volume: 0.8,
    gain: 0.5,
    pan: 0,
    clips: [
      { id: "clip_a", name: "A", start: 0, length: 4, type: "midi" } as any,
    ],
    notes: [
      { id: "n1", midi: 36, step: 0, length: 2, velocity: 0.9 },
      { id: "n2", midi: 43, step: 8, length: 1, velocity: 0.7 },
    ],
    steps: [true, false, true],
    activePatternSlotId: "slot-0",
    ...overrides,
  } as TrackModel;
}

describe("track freeze helpers", () => {
  it("rounds clip length up to a quarter bar", () => {
    // 120 BPM → 2 s per bar in 4/4.
    expect(frozenClipBars(2, 120)).toBe(1);
    expect(frozenClipBars(2.1, 120)).toBe(1.25);
    expect(frozenClipBars(3.9, 120)).toBe(2);
    expect(frozenClipBars(0, 120)).toBe(0.25);
  });

  it("follows a 3/4 meter", () => {
    // 1.5 s per bar: a 2 s render needs 1.5 bars, not 1.
    expect(frozenClipBars(2, 120, { beats: 3, unit: 4 })).toBe(1.5);
    expect(frozenClipBars(1.5, 120, { beats: 3, unit: 4 })).toBe(1);
  });

  it("follows a 6/8 meter", () => {
    // Six eighths are also 1.5 s at 120 BPM.
    expect(frozenClipBars(2, 120, { beats: 6, unit: 8 })).toBe(1.5);
    expect(frozenClipBars(1.5, 120, { beats: 6, unit: 8 })).toBe(1);
  });

  it("falls back to 4/4 for an unusable meter", () => {
    expect(frozenClipBars(2, 120, { beats: 0, unit: 3 })).toBe(1);
  });

  it("replaces the pattern with one audio clip and keeps a backup", () => {
    const track = makeTrack();
    const frozen = buildFrozenTrack(track, {
      clipId: "frozen_1",
      durationSeconds: 2,
      tempo: 120,
      meter: { beats: 3, unit: 4 },
      now: 1000,
    });

    expect(isTrackFrozen(frozen)).toBe(true);
    expect(frozen.notes).toEqual([]);
    expect(frozen.steps.every((step) => step === false)).toBe(true);
    expect(frozen.clips).toHaveLength(1);
    expect(frozen.clips[0]).toMatchObject({
      id: "frozen_1",
      type: "audio",
      start: 0,
      length: 1.5,
      audioRefId: "frozen_1",
      // Freeze renders before the live channel, so the clip stays unity and
      // the fader is applied once on playback.
      clipGain: 1,
    });
    expect(frozen.frozenBackup?.notes).toHaveLength(2);
    expect(frozen.frozenBackup?.clips).toHaveLength(1);
    expect(frozen.frozenBackup?.bakedAt).toBe(1000);
  });

  it("clears baked inserts from the frozen channel and restores them on thaw", () => {
    const fxSlots = [
      { id: "eq", type: "EQ", params: { gain: 3 }, enabled: true },
      { id: "comp", type: "Compressor", params: {}, enabled: true },
    ] as any;
    const pluginIds = ["smuve.saturation.v2", "smuve.eq.mastering.v2"];
    const bypassedPluginIds = ["smuve.eq.mastering.v2"];
    const track = makeTrack({ fxSlots, pluginIds, bypassedPluginIds, sendA: 0.4 });
    const frozen = buildFrozenTrack(track, {
      clipId: "frozen_1",
      durationSeconds: 2,
      tempo: 120,
      now: 1,
    });

    // The rack and live plugin chain are baked into the audio: running either
    // again would double-process every insert. Sends and fader were not baked.
    expect(frozen.fxSlots).toEqual([]);
    expect(frozen.pluginIds).toEqual([]);
    expect(frozen.bypassedPluginIds).toEqual([]);
    expect(frozen.sendA).toBe(0.4);
    expect(frozen.gain).toBe(0.5);
    expect(frozen.frozenBackup?.fxSlots).toEqual(fxSlots);
    expect(frozen.frozenBackup?.pluginIds).toEqual(pluginIds);
    expect(frozen.frozenBackup?.bypassedPluginIds).toEqual(bypassedPluginIds);

    const thawed = restoreFrozenTrack(frozen);
    expect(thawed.fxSlots).toEqual(fxSlots);
    expect(thawed.pluginIds).toEqual(pluginIds);
    expect(thawed.bypassedPluginIds).toEqual(bypassedPluginIds);
  });

  it("restores notes, clips and the pattern slot on thaw", () => {
    const track = makeTrack();
    const frozen = buildFrozenTrack(track, {
      clipId: "frozen_1",
      durationSeconds: 2,
      tempo: 120,
      now: 1,
    });
    const thawed = restoreFrozenTrack(frozen);

    expect(isTrackFrozen(thawed)).toBe(false);
    expect(thawed.notes).toEqual(track.notes);
    expect(thawed.clips).toEqual(track.clips);
    expect(thawed.steps).toEqual(track.steps);
    expect(thawed.activePatternSlotId).toBe("slot-0");
    expect((thawed as any).frozenBackup).toBeUndefined();
  });

  it("is idempotent: freezing a frozen track and thawing a live one are no-ops", () => {
    const track = makeTrack();
    const frozen = buildFrozenTrack(track, {
      clipId: "frozen_1",
      durationSeconds: 2,
      tempo: 120,
      now: 1,
    });
    expect(
      buildFrozenTrack(frozen, {
        clipId: "frozen_2",
        durationSeconds: 4,
        tempo: 120,
        now: 2,
      }),
    ).toBe(frozen);
    expect(restoreFrozenTrack(track)).toBe(track);
  });
});
