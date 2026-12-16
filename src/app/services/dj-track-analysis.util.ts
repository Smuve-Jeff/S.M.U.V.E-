/**
 * Pure offline BPM/key analysis for tracks loaded on the DJ decks.
 *
 * The booth keeps the analysis with the saved track so a reload does not lose
 * the tempo or key the DJ already worked out. Both estimators are deterministic
 * and run on a small window of the decoded buffer.
 */

export interface DeckTrackAnalysis {
  /** Rounded beats per minute, or null when the signal has no clear pulse. */
  bpm: number | null;
  /** e.g. "C major" / "A minor", or null when the audio is silent/too short. */
  musicalKey: string | null;
}

/** Structural subset of AudioBuffer so tests can pass plain objects. */
export interface DeckAnalysisBuffer {
  duration?: number;
  sampleRate: number;
  numberOfChannels: number;
  length: number;
  getChannelData(channel: number): Float32Array;
}

const NOTE_NAMES = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

/** Krumhansl-Schmuckler key profiles, starting on the tonic. */
const MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

const MAX_BPM_SECONDS = 45;
const MAX_KEY_SECONDS = 15;
const KEY_MIN_CORRELATION = 0.45;
const BPM_MIN_CORRELATION = 0.15;

function fullMono(buffer: DeckAnalysisBuffer, maxSamples: number): Float32Array {
  const length = Math.min(buffer.length, maxSamples);
  if (!(length > 0) || !(buffer.sampleRate > 0)) return new Float32Array(0);
  const channels = Math.max(1, buffer.numberOfChannels);
  const out = new Float32Array(length);
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel);
    const usable = Math.min(data.length, length);
    for (let index = 0; index < usable; index++) {
      out[index] += data[index] / channels;
    }
  }
  return out;
}

function detectBpm(buffer: DeckAnalysisBuffer): number | null {
  const sampleRate = buffer.sampleRate;
  if (!(sampleRate > 0)) return null;
  const maxSamples = Math.floor(sampleRate * MAX_BPM_SECONDS);
  const mono = fullMono(buffer, maxSamples);
  if (mono.length < Math.round(sampleRate * 1.5)) return null;

  // Energy envelope at roughly 23 ms frames: fast enough to separate beats,
  // long enough that a single-sample click cannot dominate the whole track.
  const frameSize = Math.max(256, Math.round(sampleRate * 0.023));
  const hop = Math.max(128, Math.round(frameSize / 2));
  if (mono.length < frameSize + hop * 8) return null;
  const frameCount = Math.floor((mono.length - frameSize) / hop) + 1;
  if (frameCount < 16) return null;

  const energy = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame++) {
    const start = frame * hop;
    let sum = 0;
    for (let index = 0; index < frameSize; index++) {
      const value = mono[start + index];
      sum += value * value;
    }
    energy[frame] = sum;
  }

  let meanEnergy = 0;
  for (let frame = 0; frame < frameCount; frame++) {
    meanEnergy += energy[frame];
  }
  meanEnergy /= frameCount;
  // Frame-aligned steady tones have a tiny phase-related ripple; ignore rises
  // below 8% of the mean energy so a sustained note is not read as a pulse.
  const onsetGate = meanEnergy * 0.08;
  const onset = new Float32Array(frameCount);
  let maxOnset = 0;
  for (let frame = 1; frame < frameCount; frame++) {
    const rise = Math.max(0, energy[frame] - energy[frame - 1]);
    if (rise <= onsetGate) continue;
    onset[frame] = rise;
    if (rise > maxOnset) maxOnset = rise;
  }
  // Constant tones and silence have no meaningful positive energy change.
  if (!(maxOnset > 1e-9)) return null;
  for (let frame = 0; frame < frameCount; frame++) {
    onset[frame] /= maxOnset;
  }

  const framesPerSecond = sampleRate / hop;
  const minLag = Math.max(1, Math.floor((framesPerSecond * 60) / 200));
  const maxLag = Math.min(
    Math.floor((framesPerSecond * 60) / 60),
    frameCount - 2,
  );
  if (maxLag <= minLag) return null;

  const scores = new Float32Array(maxLag + 1);
  let bestLag = -1;
  let bestScore = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let dot = 0;
    let left = 0;
    let right = 0;
    for (let index = 0; index + lag < frameCount; index++) {
      const a = onset[index];
      const b = onset[index + lag];
      dot += a * b;
      left += a * a;
      right += b * b;
    }
    const denominator = Math.sqrt(left * right);
    const score = denominator > 1e-9 ? dot / denominator : 0;
    scores[lag] = score;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  if (bestLag < 0 || bestScore < BPM_MIN_CORRELATION) return null;

  // Parabolic interpolation around the winning lag sharpens the integer frame
  // grid; at 86 frames/s a whole-frame step is about 2 BPM.
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const previous = scores[bestLag - 1];
    const current = scores[bestLag];
    const next = scores[bestLag + 1];
    const denominator = previous - 2 * current + next;
    if (Math.abs(denominator) > 1e-9) {
      const offset = (0.5 * (previous - next)) / denominator;
      if (Number.isFinite(offset) && Math.abs(offset) < 0.5) {
        refinedLag = bestLag + offset;
      }
    }
  }

  const bpm = (60 * framesPerSecond) / refinedLag;
  if (!Number.isFinite(bpm) || bpm < 40 || bpm > 220) return null;
  return Math.round(bpm);
}

function goertzelPower(
  samples: Float32Array,
  frequency: number,
  sampleRate: number,
): number {
  if (!(frequency > 0) || !(sampleRate > 0)) return 0;
  const omega = (2 * Math.PI * frequency) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  for (let index = 0; index < samples.length; index++) {
    const s0 = samples[index] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
}

function pearson(a: number[], b: number[]): number {
  const count = Math.min(a.length, b.length);
  if (count === 0) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let index = 0; index < count; index++) {
    meanA += a[index];
    meanB += b[index];
  }
  meanA /= count;
  meanB /= count;
  let dot = 0;
  let varA = 0;
  let varB = 0;
  for (let index = 0; index < count; index++) {
    const da = a[index] - meanA;
    const db = b[index] - meanB;
    dot += da * db;
    varA += da * da;
    varB += db * db;
  }
  const denominator = Math.sqrt(varA * varB);
  return denominator > 1e-12 ? dot / denominator : 0;
}

function detectKey(buffer: DeckAnalysisBuffer): string | null {
  const sampleRate = buffer.sampleRate;
  if (!(sampleRate > 0)) return null;
  const maxSamples = Math.floor(sampleRate * MAX_KEY_SECONDS);
  const mono = fullMono(buffer, maxSamples);
  if (mono.length < 1024) return null;

  const windowSize = Math.min(8192, mono.length);
  if (windowSize < 1024) return null;
  const windowCount = Math.max(1, Math.min(4, Math.floor(mono.length / 4096)));
  const starts: number[] = [];
  if (windowCount <= 1) {
    starts.push(0);
  } else {
    const step = (mono.length - windowSize) / (windowCount - 1);
    for (let index = 0; index < windowCount; index++) {
      starts.push(Math.max(0, Math.round(index * step)));
    }
  }

  const hann = new Float32Array(windowSize);
  for (let index = 0; index < windowSize; index++) {
    hann[index] = 0.5 * (1 - Math.cos((2 * Math.PI * index) / (windowSize - 1)));
  }

  const chroma = new Array<number>(12).fill(0);
  for (const start of starts) {
    const window = new Float32Array(windowSize);
    let windowEnergy = 0;
    for (let index = 0; index < windowSize; index++) {
      const value = mono[start + index] * hann[index];
      window[index] = value;
      windowEnergy += value * value;
    }
    if (windowEnergy < 1e-9) continue;

    // MIDI 48 (C3) through 83 (B5): the harmonic range a dance record's bass,
    // chords and lead occupy most of the time.
    for (let midi = 48; midi <= 83; midi++) {
      const frequency = 440 * Math.pow(2, (midi - 69) / 12);
      chroma[midi % 12] += goertzelPower(window, frequency, sampleRate);
    }
  }

  const total = chroma.reduce((sum, value) => sum + value, 0);
  if (!(total > 1e-9)) return null;

  let bestRoot = 0;
  let bestMode: "major" | "minor" = "major";
  let bestCorrelation = -1;
  for (let root = 0; root < 12; root++) {
    for (const [mode, profile] of [
      ["major", MAJOR_PROFILE],
      ["minor", MINOR_PROFILE],
    ] as const) {
      const rotated = profile.map(
        (_value, degree) => profile[(degree - root + 12) % 12],
      );
      const correlation = pearson(chroma, rotated);
      if (correlation > bestCorrelation) {
        bestCorrelation = correlation;
        bestRoot = root;
        bestMode = mode;
      }
    }
  }
  if (bestCorrelation < KEY_MIN_CORRELATION) return null;
  return `${NOTE_NAMES[bestRoot]} ${bestMode}`;
}

/** Estimate tempo and musical key from a decoded track buffer. */
export function analyzeDeckTrack(
  buffer: DeckAnalysisBuffer,
): DeckTrackAnalysis {
  if (!buffer || !(buffer.length > 0) || !(buffer.sampleRate > 0)) {
    return { bpm: null, musicalKey: null };
  }
  // Both estimators read independent windows; a failure in one must not drop
  // the other value.
  let bpm: number | null = null;
  let musicalKey: string | null = null;
  try {
    bpm = detectBpm(buffer);
  } catch {
    bpm = null;
  }
  try {
    musicalKey = detectKey(buffer);
  } catch {
    musicalKey = null;
  }
  return { bpm, musicalKey };
}
