import { Injectable, inject, signal, computed } from '@angular/core';
import { AiService } from './ai.service';
import { LoggingService } from './logging.service';
import { AuxAudioContextService } from './aux-audio-context.service';
import { openWavPcmReader } from '../studio/waveform-peaks';
import {
  openCompressedAudioSource,
  type CompressedAudioSource,
} from './compressed-audio-source';

/**
 * Measured features of an uploaded vocal take. Extracted from the raw samples
 * so the model reviews evidence instead of a bare instruction.
 */
export interface VocalAnalysis {
  durationSeconds: number;
  peakDb: number;
  rmsDb: number;
  /** Peak-to-RMS distance — a proxy for dynamic range / compression need. */
  crestDb: number;
  silentRatio: number;
  clippedSamples: number;
  sampleRate: number;
  channels: number;
}

interface VocalCounts {
  length: number;
  peak: number;
  sumSquares: number;
  silent: number;
  clipped: number;
}

function countVocalSample(counts: VocalCounts, sample: number): void {
  const magnitude = Math.abs(sample);
  if (magnitude > counts.peak) counts.peak = magnitude;
  counts.sumSquares += sample * sample;
  if (magnitude < 1e-4) counts.silent += 1;
  if (magnitude >= 0.999) counts.clipped += 1;
  counts.length += 1;
}

function vocalAnalysisFromCounts(
  counts: VocalCounts,
  durationSeconds: number,
  sampleRate: number,
  channels: number,
): VocalAnalysis {
  const length = counts.length;
  const rms = length ? Math.sqrt(counts.sumSquares / length) : 0;
  const toDb = (value: number) =>
    Number((20 * Math.log10(Math.max(value, 1e-6))).toFixed(1));
  const peakDb = toDb(counts.peak);
  const rmsDb = toDb(rms);
  return {
    durationSeconds: Number((durationSeconds || 0).toFixed(2)),
    peakDb,
    rmsDb,
    crestDb: Number((peakDb - rmsDb).toFixed(1)),
    silentRatio: Number((length ? counts.silent / length : 0).toFixed(3)),
    clippedSamples: counts.clipped,
    sampleRate,
    channels,
  };
}

/**
 * Pure, browser-free analysis of a decoded vocal buffer. Exported so it can be
 * unit tested with a hand-built buffer and reused by any surface.
 */
export function analyzeVocalBuffer(buffer: AudioBuffer): VocalAnalysis {
  const channel = buffer.getChannelData(0);
  const counts: VocalCounts = {
    length: 0,
    peak: 0,
    sumSquares: 0,
    silent: 0,
    clipped: 0,
  };
  for (let i = 0; i < channel.length; i++) {
    countVocalSample(counts, channel[i]);
  }
  return vocalAnalysisFromCounts(
    counts,
    buffer.duration || 0,
    buffer.sampleRate,
    buffer.numberOfChannels,
  );
}

/**
 * Measure an uploaded take from bounded reads: WAV frames through Blob slices
 * or compressed packets through MediaBunny windows. Returns null for
 * unreadable or unsupported blobs so the caller keeps its decode fallback.
 */
export async function analyzeVocalBlob(
  blob: Blob | null | undefined,
): Promise<VocalAnalysis | null> {
  if (!blob || blob.size === 0) return null;
  const wav = await analyzeWavVocalBlob(blob);
  if (wav) return wav;
  return analyzeCompressedVocalBlob(blob);
}

async function analyzeWavVocalBlob(blob: Blob): Promise<VocalAnalysis | null> {
  let reader: Awaited<ReturnType<typeof openWavPcmReader>>;
  try {
    reader = await openWavPcmReader(blob);
  } catch {
    return null;
  }
  if (!reader || reader.channels <= 0 || !(reader.totalFrames > 0)) {
    return null;
  }
  const counts: VocalCounts = {
    length: 0,
    peak: 0,
    sumSquares: 0,
    silent: 0,
    clipped: 0,
  };
  const chunkFrames = 65536;
  try {
    for (let start = 0; start < reader.totalFrames; start += chunkFrames) {
      const count = Math.min(chunkFrames, reader.totalFrames - start);
      const part = await reader.readFrames(start, count);
      if (!part || part.left.length < count) return null;
      for (let i = 0; i < count; i++) {
        countVocalSample(counts, part.left[i]);
      }
    }
  } catch {
    return null;
  }
  if (!(counts.length > 0)) return null;
  return vocalAnalysisFromCounts(
    counts,
    reader.totalFrames / reader.sampleRate,
    reader.sampleRate,
    reader.channels,
  );
}

async function analyzeCompressedVocalBlob(
  blob: Blob,
): Promise<VocalAnalysis | null> {
  let source: CompressedAudioSource;
  try {
    source = await openCompressedAudioSource(blob);
  } catch {
    return null;
  }
  if (!source) return null;
  const duration = source.duration;
  const sampleRate = source.sampleRate;
  const channels = source.channels;
  if (!(duration > 0) || !(sampleRate > 0)) {
    source.dispose?.();
    return null;
  }
  const counts: VocalCounts = {
    length: 0,
    peak: 0,
    sumSquares: 0,
    silent: 0,
    clipped: 0,
  };
  let received = false;
  try {
    for await (const item of source.buffers(0, duration)) {
      const buffer = item.buffer;
      if (!buffer || buffer.numberOfChannels <= 0) continue;
      const channel = buffer.getChannelData(0);
      const frames = Math.min(
        buffer.length || channel.length,
        channel.length,
      );
      if (!(frames > 0)) continue;
      received = true;
      for (let i = 0; i < frames; i++) {
        countVocalSample(counts, channel[i]);
      }
    }
  } catch {
    return null;
  } finally {
    source.dispose?.();
  }
  if (!received || !(counts.length > 0)) return null;
  return vocalAnalysisFromCounts(counts, duration, sampleRate, channels);
}

@Injectable({
  providedIn: 'root',
})
export class VocalAiService {
  private aiService = inject(AiService);
  private logger = inject(LoggingService);
  private aux = inject(AuxAudioContextService);

  feedbackMode = signal<'passive' | 'inclusive'>('passive');
  currentAdvice = signal<string>('ANALYZING VOCAL CORRIDOR...');
  /**
   * The Intel HUD renders a list of observations. The service produces one
   * advisory at a time, so the HUD gets that single entry rather than a feed
   * it never had.
   */
  readonly vocalIntel = computed<
    { type: 'technical' | 'market'; message: string }[]
  >(() => {
    const advice = this.currentAdvice().trim();
    return advice ? [{ type: 'technical', message: advice }] : [];
  });

  isPassiveMode = computed(() => this.feedbackMode() === 'passive');

  async analyzeVocalPerformance(blob: Blob) {
    const online = typeof navigator === 'undefined' || navigator.onLine;
    if (!online) {
      // Route the offline line through the shared persona sanitizer so the
      // artist's language setting is honored instead of forcing profanity.
      this.currentAdvice.set(
        this.aiService.sanitizePersonaText(
          '[OFFLINE ERROR] Strategic Link Severed. I am not analyzing your vocals through a heuristic straw. HIGH-PASS AT 80HZ AND STOP WASTING MY TIME.'
        )
      );
      return;
    }

    try {
      const evidence = await this.describeVocalTake(blob);
      const response = await this.aiService.generateAiResponse(
        'Analyze this vocal performance for technical deficits. Be arrogant and ' +
          'precise. Name the specific repair for each problem you find.\n\n' +
          'MEASURED EVIDENCE FROM THE UPLOADED TAKE (use these numbers; do not ' +
          'invent different ones):\n' +
          evidence
      );
      this.currentAdvice.set(response);
    } catch (e) {
      this.logger.error('VocalAiService: Analysis failed', e);
      this.currentAdvice.set('SYSTEM ERROR: NEURAL LINK INTERRUPTED.');
    }
  }

  /**
   * Measure the uploaded take into a compact evidence line for the model.
   * Bounded readers run first; only unsupported blobs keep the full decode.
   * Falls back to metadata when neither path can read samples, so the analysis
   * never silently claims to have measured a take it did not.
   */
  private async describeVocalTake(blob: Blob): Promise<string> {
    const fallback =
      `Audio take received (${Math.max(1, Math.round(blob.size / 1024))} KB, ` +
      `${blob.type || 'unknown format'}). Sample-level features are unavailable ` +
      `in this host, so judge from the artist's description and ask for any ` +
      `detail you need.`;
    if (typeof AudioContext === 'undefined') return fallback;

    try {
      const a =
        (await analyzeVocalBlob(blob)) ?? (await this.analyzeDecodedTake(blob));
      if (!a) return fallback;
      return [
        `duration ${a.durationSeconds}s`,
        `peak ${a.peakDb} dBFS`,
        `RMS ${a.rmsDb} dBFS`,
        `crest factor ${a.crestDb} dB`,
        `silence ${(a.silentRatio * 100).toFixed(1)}%`,
        `clipped samples ${a.clippedSamples}`,
        `${a.channels}ch @ ${a.sampleRate} Hz`,
      ].join(' \u00b7 ');
    } catch {
      return fallback;
    }
  }

  /** Full-decode fallback when bounded readers cannot open the uploaded take. */
  private async analyzeDecodedTake(blob: Blob): Promise<VocalAnalysis | null> {
    try {
      // Decode-only work shares one analysis context instead of opening (and
      // tearing down) a fresh interactive output stream per take.
      const ctx = this.aux.analysisContext();
      const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
      return analyzeVocalBuffer(decoded);
    } catch {
      return null;
    }
  }

  setFeedbackMode(mode: 'passive' | 'inclusive') {
    this.feedbackMode.set(mode);
  }

  toggleFeedbackMode() {
    this.feedbackMode.update((v) =>
      v === 'passive' ? 'inclusive' : 'passive'
    );
  }
}
