import { analyzeDeckTrack, DeckAnalysisBuffer } from "./dj-track-analysis.util";

function makeBuffer(samples: Float32Array, sampleRate = 44100): DeckAnalysisBuffer {
  return {
    sampleRate,
    numberOfChannels: 1,
    length: samples.length,
    duration: samples.length / sampleRate,
    getChannelData: () => samples,
  };
}

function makeClicks(bpm: number, seconds = 6, sampleRate = 44100): Float32Array {
  const samples = new Float32Array(Math.floor(sampleRate * seconds));
  const interval = Math.floor((60 / bpm) * sampleRate);
  for (let start = 0; start < samples.length; start += interval) {
    for (let index = 0; index < 900 && start + index < samples.length; index++) {
      samples[start + index] = 0.8 * Math.exp(-index / 180);
    }
  }
  return samples;
}

function makeChord(frequencies: number[], seconds = 2, sampleRate = 44100): Float32Array {
  const length = Math.floor(sampleRate * seconds);
  const samples = new Float32Array(length);
  for (let index = 0; index < length; index++) {
    const time = index / sampleRate;
    let value = 0;
    for (const frequency of frequencies) {
      value += Math.sin(2 * Math.PI * frequency * time) / frequencies.length;
    }
    samples[index] = value * 0.7;
  }
  return samples;
}

describe("analyzeDeckTrack", () => {
  it("finds the pulse of a 120 BPM click track", () => {
    const result = analyzeDeckTrack(makeBuffer(makeClicks(120)));
    expect(result.bpm).not.toBeNull();
    expect(result.bpm!).toBeGreaterThanOrEqual(118);
    expect(result.bpm!).toBeLessThanOrEqual(122);
  });

  it("finds the pulse of a 128 BPM click track", () => {
    const result = analyzeDeckTrack(makeBuffer(makeClicks(128)));
    expect(result.bpm).not.toBeNull();
    expect(result.bpm!).toBeGreaterThanOrEqual(126);
    expect(result.bpm!).toBeLessThanOrEqual(130);
  });

  it("reads a C major chord as C major", () => {
    const result = analyzeDeckTrack(
      makeBuffer(makeChord([261.63, 329.63, 392.0])),
    );
    expect(result.musicalKey).toBe("C major");
  });

  it("reads an A minor chord as A minor", () => {
    const result = analyzeDeckTrack(
      makeBuffer(makeChord([220.0, 261.63, 329.63])),
    );
    expect(result.musicalKey).toBe("A minor");
  });

  it("reports nothing for silence", () => {
    const result = analyzeDeckTrack(makeBuffer(new Float32Array(44100)));
    expect(result).toEqual({ bpm: null, musicalKey: null });
  });

  it("reports nothing for a too-short buffer", () => {
    const result = analyzeDeckTrack(makeBuffer(new Float32Array(100)));
    expect(result).toEqual({ bpm: null, musicalKey: null });
  });

  it("reports no BPM for a steady tone but still reads its pitch class", () => {
    const result = analyzeDeckTrack(
      makeBuffer(makeChord([440.0], 2)),
    );
    expect(result.bpm).toBeNull();
    expect(result.musicalKey).toContain("major");
  });
});
