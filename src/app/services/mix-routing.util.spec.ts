import {
  isTrackAudibleUnderSolo,
  isTrackIsolatedBySolo,
} from './mix-routing.util';

describe('isTrackAudibleUnderSolo', () => {
  const channel = (overrides: Record<string, unknown> = {}) => ({
    id: 'channel',
    type: 'midi',
    muted: false,
    soloed: false,
    soloSafe: false,
    ...overrides,
  });

  it('keeps an unmuted channel audible when nothing is soloed', () => {
    const track = channel();
    expect(isTrackAudibleUnderSolo(track, [track])).toBe(true);
  });

  it('keeps a muted channel silent even when it is solo-safe', () => {
    const track = channel({ muted: true, soloSafe: true });
    expect(isTrackAudibleUnderSolo(track, [track])).toBe(false);
  });

  it('opens members of a soloed group bus and closes unrelated channels', () => {
    const member = channel({ id: 'kick', busId: 'drum-bus' });
    const otherMember = channel({ id: 'snare', busId: 'drum-bus' });
    const outsider = channel({ id: 'bass' });
    const bus = channel({ id: 'drum-bus', type: 'bus', soloed: true });
    const tracks = [member, otherMember, outsider, bus];

    expect(isTrackAudibleUnderSolo(member, tracks)).toBe(true);
    expect(isTrackAudibleUnderSolo(otherMember, tracks)).toBe(true);
    expect(isTrackAudibleUnderSolo(outsider, tracks)).toBe(false);
    expect(isTrackAudibleUnderSolo(bus, tracks)).toBe(true);
  });

  it('opens a solo-safe bus under another channel solo', () => {
    const member = channel({ id: 'guide', busId: 'cue-bus' });
    const soloed = channel({ id: 'lead', soloed: true });
    const bus = channel({ id: 'cue-bus', type: 'bus', soloSafe: true });

    expect(isTrackAudibleUnderSolo(member, [member, soloed, bus])).toBe(true);
  });

  it('follows nested bus routing to a soloed ancestor', () => {
    const member = channel({ id: 'kick', busId: 'child-bus' });
    const child = channel({ id: 'child-bus', type: 'bus', busId: 'parent-bus' });
    const parent = channel({ id: 'parent-bus', type: 'bus', soloed: true });

    expect(isTrackAudibleUnderSolo(member, [member, child, parent])).toBe(true);
  });

  it('does not leak non-soloed members when one member is soloed', () => {
    const soloedMember = channel({ id: 'kick', busId: 'drum-bus', soloed: true });
    const sibling = channel({ id: 'snare', busId: 'drum-bus' });
    const bus = channel({ id: 'drum-bus', type: 'bus' });

    expect(isTrackAudibleUnderSolo(soloedMember, [soloedMember, sibling, bus])).toBe(true);
    expect(isTrackAudibleUnderSolo(sibling, [soloedMember, sibling, bus])).toBe(false);
  });
});

describe('isTrackIsolatedBySolo', () => {
  const channel = (overrides: Record<string, unknown> = {}) => ({
    id: 'channel',
    type: 'midi',
    muted: false,
    soloed: false,
    soloSafe: false,
    ...overrides,
  });

  it('is off when solo-in-place is off or nothing is soloed', () => {
    const track = channel();
    const soloed = channel({ id: 'lead', soloed: true });
    expect(isTrackIsolatedBySolo(soloed, [track, soloed], false)).toBe(false);
    expect(isTrackIsolatedBySolo(track, [track, soloed], true)).toBe(true);
    expect(isTrackIsolatedBySolo(track, [track], true)).toBe(false);
  });

  it('keeps soloed, solo-safe, muted and bus channels out of the isolation set', () => {
    const soloed = channel({ id: 'lead', soloed: true });
    const safe = channel({ id: 'guide', soloSafe: true });
    const muted = channel({ id: 'muted', muted: true });
    const bus = channel({ id: 'drum-bus', type: 'bus' });
    const tracks = [soloed, safe, muted, bus];

    expect(isTrackIsolatedBySolo(soloed, tracks, true)).toBe(false);
    expect(isTrackIsolatedBySolo(safe, tracks, true)).toBe(false);
    expect(isTrackIsolatedBySolo(muted, tracks, true)).toBe(false);
    expect(isTrackIsolatedBySolo(bus, tracks, true)).toBe(false);
  });

  it('keeps members of a soloed bus open and isolates unrelated channels', () => {
    const kick = channel({ id: 'kick', busId: 'drum-bus' });
    const snare = channel({ id: 'snare', busId: 'drum-bus' });
    const bass = channel({ id: 'bass' });
    const bus = channel({ id: 'drum-bus', type: 'bus', soloed: true });
    const tracks = [kick, snare, bass, bus];

    expect(isTrackIsolatedBySolo(kick, tracks, true)).toBe(false);
    expect(isTrackIsolatedBySolo(snare, tracks, true)).toBe(false);
    expect(isTrackIsolatedBySolo(bass, tracks, true)).toBe(true);
  });
});
