/**
 * Monophonic audio-to-MIDI.
 *
 * A pragmatic transcription for a single voice or hummed line: autocorrelation
 * per frame, a clarity gate, median smoothing, then note segmentation. It is
 * deliberately not a polyphonic transcriber — chords and drums need a spectral
 * model, and pretending otherwise would produce worse notes than no notes.
 */
import { openCompressedAudioSource } from "../services/compressed-audio-source";
import { openAiffPcmReader } from "../services/aiff-format.util";
import { openWavPcmReader } from "./waveform-peaks";

export interface TranscribedNote {
  /** MIDI note number (rounded to the nearest semitone). */
  midi: number;
  /** Start in seconds from the beginning of the buffer. */
  startSec: number;
  /** Duration in seconds. */
  durationSec: number;
  /** 0..1, from the frame's RMS relative to the loudest frame. */
  velocity: number;
}

export interface TranscribeOptions {
  /** Lowest MIDI note accepted (default C1 = 24). */
  minMidi?: number;
  /** Highest MIDI note accepted (default C7 = 96). */
  maxMidi?: number;
  /** Normalised autocorrelation threshold (default 0.55). */
  clarityThreshold?: number;
  /** RMS below this is silence (default 0.005). */
  silenceThreshold?: number;
}

export interface TranscribeRange {
  /** Start of the analysed region in seconds from the start of the source. */
  startSeconds?: number;
  /** End of the analysed region in seconds; defaults to the end of the source. */
  endSeconds?: number;
}

const DEFAULT_OPTIONS: Required<TranscribeOptions> = {
  minMidi: 24,
  maxMidi: 96,
  clarityThreshold: 0.55,
  silenceThreshold: 0.005,
};

/** Autocorrelation pitch for one frame; null when the frame is unvoiced. */
export function detectPitch(
  frame: Float32Array,
  sampleRate: number,
  options: TranscribeOptions = {},
): number | null {
  const { clarityThreshold, silenceThreshold } = {
    ...DEFAULT_OPTIONS,
    ...options,
  };
  if (!frame.length || sampleRate <= 0) return null;

  // Remove DC and measure level first: autocorrelation on silence is noise.
  let mean = 0;
  for (let i = 0; i < frame.length; i++) mean += frame[i];
  mean /= frame.length;

  let energy = 0;
  const centred = new Float32Array(frame.length);
  for (let i = 0; i < frame.length; i++) {
    centred[i] = frame[i] - mean;
    energy += centred[i] * centred[i];
  }
  const rms = Math.sqrt(energy / frame.length);
  if (rms < silenceThreshold) return null;

  const minLag = Math.max(2, Math.floor(sampleRate / 1200));
  const maxLag = Math.min(
    frame.length - 1,
    Math.floor(sampleRate / 55),
  );
  if (maxLag <= minLag) return null;

  const correlations = new Float32Array(maxLag + 2);
  let bestLag = -1;
  let bestCorrelation = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let correlation = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i + lag < centred.length; i++) {
      correlation += centred[i] * centred[i + lag];
      normA += centred[i] * centred[i];
      normB += centred[i + lag] * centred[i + lag];
    }
    const denominator = Math.sqrt(normA * normB);
    const normalised = denominator > 0 ? correlation / denominator : 0;
    correlations[lag] = normalised;
    if (normalised > bestCorrelation) {
      bestCorrelation = normalised;
      bestLag = lag;
    }
  }

  if (bestLag < 0 || bestCorrelation < clarityThreshold) return null;

  // Pick the FIRST local peak that is nearly as strong as the global one.
  // A periodic signal correlates just as well at 2×, 3× and 4× the true lag,
  // and taking the global maximum reports the pitch an octave or two low.
  const nearBest = bestCorrelation * 0.9;
  for (let lag = minLag; lag <= bestLag; lag++) {
    const value = correlations[lag];
    if (
      value >= nearBest &&
      value >= correlations[lag - 1] &&
      value >= correlations[lag + 1]
    ) {
      bestLag = lag;
      bestCorrelation = value;
      break;
    }
  }
  const frequency = sampleRate / bestLag;
  if (!Number.isFinite(frequency) || frequency < 55 || frequency > 1200) {
    return null;
  }
  return frequency;
}

/** Frequency in Hz → nearest MIDI note. */
export function frequencyToMidi(frequency: number): number {
  return Math.round(69 + 12 * Math.log2(frequency / 440));
}

function pitchFrameFor(
  frame: Float32Array,
  sampleRate: number,
  opts: Required<TranscribeOptions>,
  peaks: { value: number },
): { midi: number; rms: number } | null {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  const rms = Math.sqrt(sum / frame.length);
  if (rms > peaks.value) peaks.value = rms;
  const frequency = detectPitch(frame, sampleRate, opts);
  if (frequency === null) return null;
  const midi = frequencyToMidi(frequency);
  return midi >= opts.minMidi && midi <= opts.maxMidi ? { midi, rms } : null;
}

function notesFromPitchFrames(
  frames: Array<{ midi: number; rms: number } | null>,
  peakRms: number,
  hop: number,
  sampleRate: number,
): TranscribedNote[] {
  // Median smoothing over five frames removes single-frame octave jumps.
  const smoothed = frames.map((frame, index) => {
    if (!frame) return null;
    const window = frames
      .slice(Math.max(0, index - 2), Math.min(frames.length, index + 3))
      .filter((candidate): candidate is { midi: number; rms: number } =>
        !!candidate,
      )
      .map((candidate) => candidate.midi)
      .sort((a, b) => a - b);
    return { midi: window[Math.floor(window.length / 2)], rms: frame.rms };
  });

  const notes: TranscribedNote[] = [];
  let current: { midi: number; startFrame: number; rms: number } | null = null;

  const flush = (endFrame: number) => {
    if (!current) return;
    const frameCount = endFrame - current.startFrame;
    if (frameCount >= 3) {
      notes.push({
        midi: current.midi,
        startSec: (current.startFrame * hop) / sampleRate,
        durationSec: (frameCount * hop) / sampleRate,
        velocity:
          peakRms > 0
            ? Math.max(0.15, Math.min(1, current.rms / peakRms))
            : 0.6,
      });
    }
    current = null;
  };

  smoothed.forEach((frame, index) => {
    if (!frame) {
      flush(index);
      return;
    }
    if (current && frame.midi === current.midi) {
      current.rms = Math.max(current.rms, frame.rms);
      return;
    }
    flush(index);
    current = { midi: frame.midi, startFrame: index, rms: frame.rms };
  });
  flush(smoothed.length);

  // A pitch transition can leave one or two frames at an in-between pitch.
  // Drop only short notes sandwiched between two different pitches; a real
  // grace note at the start or end of a phrase is preserved.
  return notes.filter((note, index) => {
    if (index === 0 || index === notes.length - 1) return true;
    const betweenDifferent =
      notes[index - 1].midi !== note.midi &&
      notes[index + 1].midi !== note.midi;
    return !(betweenDifferent && note.durationSec < 0.12);
  });
}

/**
 * Transcribe a monophonic AudioBuffer into notes.
 *
 * Analysis runs at roughly 12 kHz (a box-filtered decimation of the source),
 * which keeps the autocorrelation cost bounded on a phone. The frame hop is
 * 10 ms at that rate, responsive enough for vocals without inventing a note
 * for every consonant. Segments shorter than three frames are discarded as
 * breath noise.
 */
export function transcribeMonophonic(
  buffer: AudioBuffer,
  options: TranscribeOptions = {},
): TranscribedNote[] {
  if (!buffer || buffer.length === 0) return [];
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const sourceRate = buffer.sampleRate;
  const source = buffer.getChannelData(0);

  // Pitch information sits below 1.2 kHz, so analysing at ~12 kHz loses no
  // note while cutting the lag search by 4× versus a 48 kHz frame.
  const decimation = Math.max(1, Math.round(sourceRate / 12_000));
  const sampleRate = sourceRate / decimation;
  let data = source;
  if (decimation > 1) {
    const downsampled = new Float32Array(Math.floor(source.length / decimation));
    for (let i = 0; i < downsampled.length; i++) {
      const base = i * decimation;
      let sum = 0;
      for (let j = 0; j < decimation; j++) sum += source[base + j];
      downsampled[i] = sum / decimation;
    }
    data = downsampled;
  }

  const frameSize = Math.max(256, Math.round(sampleRate * 0.043));
  const hop = Math.max(32, Math.round(sampleRate * 0.01));
  const frames: Array<{ midi: number; rms: number } | null> = [];
  const peaks = { value: 0 };

  for (let start = 0; start + frameSize <= data.length; start += hop) {
    const frame = data.subarray(start, start + frameSize);
    frames.push(pitchFrameFor(frame, sampleRate, opts, peaks));
  }

  return notesFromPitchFrames(frames, peaks.value, hop, sampleRate);
}

interface BoundedMonoSource {
  sampleRate: number;
  totalFrames: number;
  readFrames(startFrame: number, frameCount: number): Promise<Float32Array | null>;
}

/** Shared bounded pitch analysis used by WAV, AIFF and compressed takes. */
async function transcribeBoundedSource(
  source: BoundedMonoSource,
  options: TranscribeOptions,
  range?: TranscribeRange,
): Promise<TranscribedNote[] | null> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const sourceRate = source.sampleRate;
  if (!(sourceRate > 0)) return null;
  const decimation = Math.max(1, Math.round(sourceRate / 12_000));
  const sampleRate = sourceRate / decimation;
  const rangeStart = Math.max(
    0,
    Math.min(
      source.totalFrames,
      Math.floor(Math.max(0, range?.startSeconds ?? 0) * sourceRate),
    ),
  );
  const rangeEnd =
    range?.endSeconds === undefined
      ? source.totalFrames
      : Math.max(
          rangeStart,
          Math.min(
            source.totalFrames,
            Math.floor(Math.max(0, range.endSeconds) * sourceRate),
          ),
        );
  const downLength = Math.floor((rangeEnd - rangeStart) / decimation);
  if (!(downLength > 0)) return [];

  const frameSize = Math.max(256, Math.round(sampleRate * 0.043));
  const hop = Math.max(32, Math.round(sampleRate * 0.01));
  const frames: Array<{ midi: number; rms: number } | null> = [];
  const peaks = { value: 0 };
  const totalUsableSource = rangeStart + downLength * decimation;
  const chunkFrames = Math.max(
    decimation,
    Math.floor(16384 / decimation) * decimation,
  );
  let buffer = new Float32Array(0);
  let bufferStart = 0;
  let nextFrameStart = 0;
  let sourceStart = rangeStart;

  while (sourceStart < totalUsableSource) {
    const readCount = Math.min(
      chunkFrames,
      totalUsableSource - sourceStart,
    );
    const pcm = await source.readFrames(sourceStart, readCount);
    if (!pcm) return null;
    const groups = Math.floor(pcm.length / decimation);
    if (groups <= 0) return null;
    const downChunk = new Float32Array(groups);
    for (let i = 0; i < groups; i++) {
      const base = i * decimation;
      let sum = 0;
      for (let j = 0; j < decimation; j++) sum += pcm[base + j];
      downChunk[i] = sum / decimation;
    }
    const merged = new Float32Array(buffer.length + downChunk.length);
    merged.set(buffer, 0);
    merged.set(downChunk, buffer.length);
    buffer = merged;

    const bufferEnd = bufferStart + buffer.length;
    while (nextFrameStart + frameSize <= bufferEnd) {
      const offset = nextFrameStart - bufferStart;
      frames.push(
        pitchFrameFor(
          buffer.subarray(offset, offset + frameSize),
          sampleRate,
          opts,
          peaks,
        ),
      );
      nextFrameStart += hop;
    }
    const consumed = nextFrameStart - bufferStart;
    if (consumed > 0) {
      buffer = buffer.slice(consumed);
      bufferStart += consumed;
    }
    sourceStart += groups * decimation;
  }

  return notesFromPitchFrames(frames, peaks.value, hop, sampleRate);
}

/**
 * Transcribe a PCM/IEEE-float WAV take through bounded Blob slices, without
 * decoding the full file into an AudioBuffer. The analysis matches
 * {@link transcribeMonophonic}; returns null for non-WAV or unreadable data so
 * the caller can keep its decode fallback.
 */
export async function transcribeWavMonophonic(
  blob: Blob,
  options: TranscribeOptions = {},
  range?: TranscribeRange,
): Promise<TranscribedNote[] | null> {
  const reader = await openWavPcmReader(blob);
  if (!reader) return null;
  return transcribeBoundedSource(
    {
      sampleRate: reader.sampleRate,
      totalFrames: reader.totalFrames,
      readFrames: async (startFrame, frameCount) =>
        (await reader.readFrames(startFrame, frameCount))?.left ?? null,
    },
    options,
    range,
  );
}

/**
 * Transcribe an AIFF/AIFF-C PCM take through bounded Blob slices. Returns null
 * for unsupported layouts or unreadable data so the caller can fall back.
 */
export async function transcribeAiffMonophonic(
  blob: Blob,
  options: TranscribeOptions = {},
  range?: TranscribeRange,
): Promise<TranscribedNote[] | null> {
  const reader = await openAiffPcmReader(blob);
  if (!reader) return null;
  return transcribeBoundedSource(
    {
      sampleRate: reader.sampleRate,
      totalFrames: reader.totalFrames,
      readFrames: async (startFrame, frameCount) =>
        (await reader.readFrames(startFrame, frameCount))?.left ?? null,
    },
    options,
    range,
  );
}

/**
 * Transcribe a compressed take by decoding bounded 10 s mono windows through
 * MediaBunny and analysing only the retained pitch frames. Returns null when
 * the container cannot be opened so the caller can keep its decode fallback.
 */
export async function transcribeCompressedMonophonic(
  blob: Blob,
  options: TranscribeOptions = {},
  range?: TranscribeRange,
): Promise<TranscribedNote[] | null> {
  let source: Awaited<ReturnType<typeof openCompressedAudioSource>>;
  try {
    source = await openCompressedAudioSource(blob);
  } catch {
    return null;
  }
  if (!source) return null;
  const sampleRate = source.sampleRate;
  const duration = source.duration;
  if (!(sampleRate > 0) || !(duration > 0) || !(source.channels > 0)) {
    source.dispose?.();
    return null;
  }
  try {
    const totalFrames = Math.max(1, Math.round(duration * sampleRate));
    const windowFrames = Math.max(1, Math.floor(10 * sampleRate));
    let cachedStart = -1;
    let cached: Float32Array | null = null;

    const loadWindow = async (
      windowStart: number,
    ): Promise<Float32Array | null> => {
      const windowEnd = Math.min(totalFrames, windowStart + windowFrames);
      const frameCount = Math.max(0, windowEnd - windowStart);
      if (!frameCount) return null;
      const out = new Float32Array(frameCount);
      const startSeconds = windowStart / sampleRate;
      const endSeconds = windowEnd / sampleRate;
      let received = false;
      for await (const item of source.buffers(startSeconds, endSeconds)) {
        const buffer = item.buffer;
        if (!buffer || buffer.numberOfChannels <= 0) continue;
        const itemRate = buffer.sampleRate || sampleRate;
        const offset = Math.round((item.timestamp - startSeconds) * itemRate);
        const data = buffer.getChannelData(0);
        const sourceStart = Math.max(0, -offset);
        const outStart = Math.max(0, offset);
        const count = Math.min(
          data.length - sourceStart,
          frameCount - outStart,
        );
        if (count <= 0) continue;
        out.set(data.subarray(sourceStart, sourceStart + count), outStart);
        received = true;
      }
      return received ? out : null;
    };

    const readFrames = async (
      startFrame: number,
      frameCount: number,
    ): Promise<Float32Array | null> => {
      const from = Math.max(0, Math.floor(startFrame));
      const to = Math.min(
        totalFrames,
        from + Math.max(0, Math.floor(frameCount)),
      );
      if (to <= from) return new Float32Array(0);
      const out = new Float32Array(to - from);
      let position = from;
      while (position < to) {
        const windowStart =
          Math.floor(position / windowFrames) * windowFrames;
        if (windowStart !== cachedStart || !cached) {
          cachedStart = windowStart;
          cached = await loadWindow(windowStart);
          if (!cached) return null;
        }
        const copyStart = position - windowStart;
        const count = Math.min(to - position, cached.length - copyStart);
        if (count <= 0) return null;
        out.set(cached.subarray(copyStart, copyStart + count), position - from);
        position += count;
      }
      return out;
    };

    return await transcribeBoundedSource(
      { sampleRate, totalFrames, readFrames },
      options,
      range,
    );
  } finally {
    source.dispose?.();
  }
}

/**
 * Transcribe a take Blob in any supported container (WAV, AIFF/AIFF-C or
 * compressed) through bounded reads. Returns null when no bounded reader can
 * open the data so the caller can keep its decode fallback.
 */
export async function transcribeBlobMonophonic(
  blob: Blob,
  options: TranscribeOptions = {},
  range?: TranscribeRange,
): Promise<TranscribedNote[] | null> {
  const wav = await transcribeWavMonophonic(blob, options, range);
  if (wav) return wav;
  const aiff = await transcribeAiffMonophonic(blob, options, range);
  if (aiff) return aiff;
  return transcribeCompressedMonophonic(blob, options, range);
}
