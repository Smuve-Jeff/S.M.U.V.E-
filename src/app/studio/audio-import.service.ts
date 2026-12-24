import { Injectable, inject, signal, computed } from "@angular/core";
import { FileLoaderService } from "../services/file-loader.service";
import { AudioEngineService } from "../services/audio-engine.service";
import { MusicManagerService } from "../services/music-manager.service";
import { LoggingService } from "../services/logging.service";
import { SnackbarService } from "../services/snackbar.service";
import { AudioStretchService } from "./audio-stretch.service";
import {
  SampleStreamer,
  createBlobSampleStreamer,
  createSampleStreamer,
} from "../services/sample-streamer.service";
import { parseAiffHeader } from "../services/aiff-format.util";
import { AuxAudioContextService } from "../services/aux-audio-context.service";

export type EnhancePreset = "clean" | "vocal" | "broadcast" | "master";

export interface EnhancePresetConfig {
  id: EnhancePreset;
  label: string;
  description: string;
  /** Rumble/plosive high-pass corner in Hz. */
  highPassHz: number;
  /** Low-shelf warmth in dB. */
  lowShelfDb: number;
  presenceHz: number;
  presenceDb: number;
  airHz: number;
  airDb: number;
  compThresholdDb: number;
  compRatio: number;
  /** True-peak target for the post-render normalize, in dBFS. */
  targetPeakDb: number;
}

/**
 * Offline quality-restoration shapes for imported audio (MP3, WAV, M4A…).
 * Each one pairs a rumble filter with musical tone shaping, glue compression
 * and a true-peak normalize so a rough bounce lands competitive in the mix.
 */
export const ENHANCE_PRESETS: readonly EnhancePresetConfig[] = [
  {
    id: "clean",
    label: "Clean Lift",
    description: "Gentle polish for instrumentals — keeps the balance intact.",
    highPassHz: 30,
    lowShelfDb: 1,
    presenceHz: 3000,
    presenceDb: 1.5,
    airHz: 10000,
    airDb: 1.5,
    compThresholdDb: -18,
    compRatio: 2,
    targetPeakDb: -1,
  },
  {
    id: "vocal",
    label: "Vocal Focus",
    description: "Clears mud and lifts diction so a vocal sits on top.",
    highPassHz: 85,
    lowShelfDb: -1.5,
    presenceHz: 3500,
    presenceDb: 3,
    airHz: 9000,
    airDb: 3,
    compThresholdDb: -20,
    compRatio: 3,
    targetPeakDb: -1,
  },
  {
    id: "broadcast",
    label: "Broadcast",
    description: "Dense, forward and consistent — podcast / radio ready.",
    highPassHz: 100,
    lowShelfDb: -2,
    presenceHz: 4000,
    presenceDb: 4,
    airHz: 8000,
    airDb: 2,
    compThresholdDb: -22,
    compRatio: 4,
    targetPeakDb: -0.8,
  },
  {
    id: "master",
    label: "Master Glue",
    description: "Warm top and tight low end for a full-mix two-track.",
    highPassHz: 25,
    lowShelfDb: 2,
    presenceHz: 2800,
    presenceDb: 1,
    airHz: 12000,
    airDb: 2.5,
    compThresholdDb: -16,
    compRatio: 2.4,
    targetPeakDb: -0.5,
  },
];

export interface ImportedAudio {
  id: string;
  name: string;
  /** Full decoded AudioBuffer — guaranteed for short samples (< threshold).
   * May be null for long imports; use the SampleStreamer to play sliced audio.
   */
  buffer: AudioBuffer | null;
  blob: Blob;
  url: string;
  duration: number;
  sampleRate: number;
  channels: number;
  /** Trim region: start/end as normalized 0-1 */
  trimStart: number;
  trimEnd: number;
  /** Gain multiplier 0-2 */
  gain: number;
  /** Non-destructive stretch metadata (1 = original) */
  stretchRatio: number;
  /** Non-destructive pitch metadata in semitones */
  pitchSemitones: number;
  /** Fade in/out (0..0.5 of clip length) */
  fadeIn: number;
  fadeOut: number;
  /** Loop region metadata (0..1 normalized) */
  loopStart: number;
  loopEnd: number;
  /** Peak normalize after processing */
  normalize: boolean;
  /** Edited buffer after applying trim + gain */
  editedBlob: Blob | null;
  editedUrl: string | null;
  /** Non-destructive offline enhancement result (null = original). */
  enhancedBuffer: AudioBuffer | null;
  /** Which enhancement shape produced `enhancedBuffer`. */
  enhancedPreset: EnhancePreset | null;
  /** SampleStreamer instance for sliced playback (long imports only). */
  sampleStreamer: SampleStreamer | null;
  /**
   * Tempo estimated from the audio at import time (null when the file was too
   * short, silent or unreadable). The artist can override it before matching.
   */
  detectedBpm?: number | null;
}

type EditSnapshot = Pick<
  ImportedAudio,
  | "trimStart"
  | "trimEnd"
  | "gain"
  | "stretchRatio"
  | "pitchSemitones"
  | "fadeIn"
  | "fadeOut"
  | "loopStart"
  | "loopEnd"
  | "normalize"
>;

import { resampleToRate } from './audio-resample.util';
import {
  transcribeBlobMonophonic,
  transcribeMonophonic,
  type TranscribedNote,
} from './audio-to-midi.util';
import { detectTempoFromBuffer } from './tempo-detect.util';

/** A phrase, not a whole song: keeps the pitch search responsive on a phone. */
const MAX_TRANSCRIBE_SECONDS = 30;

/** Below this the tempo estimate is a guess, so the editor shows nothing. */
const TEMPO_CONFIDENCE_FLOOR = 0.35;

@Injectable({ providedIn: "root" })
export class AudioImportService {
  private fileLoader = inject(FileLoaderService);
  private audioEngine = inject(AudioEngineService);
  private musicManager = inject(MusicManagerService);
  private logger = inject(LoggingService);
  private snackbar = inject(SnackbarService);
  private stretch = inject(AudioStretchService);
  private auxAudio = inject(AuxAudioContextService);

  /** All imported audio files */
  importedAudio = signal<ImportedAudio[]>([]);

  /** Currently selected audio for editing */
  selectedAudio = signal<ImportedAudio | null>(null);

  /** Loading state */
  isLoading = signal(false);

  /** Selected enhancement shape for the import editor. */
  enhancePreset = signal<EnhancePreset>("clean");
  /** True while an offline enhancement render is in flight. */
  isEnhancing = signal(false);
  /** True while the selected import is being transcribed to MIDI. */
  isTranscribing = signal(false);
  /** Preset catalogue for the UI. */
  readonly enhancePresets = ENHANCE_PRESETS;

  private appliedEditState = new Map<string, EditSnapshot>();

  /** Total imported duration summary */
  totalDuration = computed(() => {
    return this.importedAudio().reduce((sum, a) => sum + a.duration, 0);
  });

  /** Open file picker and import audio files */
  async importFiles(): Promise<void> {
    this.isLoading.set(true);
    try {
      const files = await this.fileLoader.pickLocalFiles(
        ".mp3,.wav,.ogg,.flac,.aif,.aiff,.aifc,.m4a",
      );
      if (files.length === 0) {
        this.isLoading.set(false);
        return;
      }

      const results: ImportedAudio[] = [];

      for (const file of files) {
        try {
          const imported = await this.prepareImportedAudio(file);
          results.push(imported);
          this.appliedEditState.set(imported.id, this.snapshot(imported));
        } catch (e) {
          this.logger.warn(`Failed to import ${file.name}`, e);
          this.snackbar.warning(`Could not import ${file.name}`);
        }
      }

      this.importedAudio.update((prev) => [...prev, ...results]);
      if (results.length > 0) {
        this.selectedAudio.set(results[0]);
        this.snackbar.success(`Imported ${results.length} audio file(s)`);
      }
    } catch (e) {
      this.logger.error("Audio import failed", e);
      this.snackbar.error("Audio import failed");
    } finally {
      this.isLoading.set(false);
    }
  }

  /**
   * Prepare one file for the import library or an arrangement drop. Long
   * uncompressed WAV files use `SampleStreamer` (the same path as the import
   * picker) instead of decoding the whole file into memory.
   */
  private async prepareImportedAudio(file: File): Promise<ImportedAudio> {
    const ctx = this.audioEngine.ctx;
    const estimatedSec = await this.estimateDurationFromFile(file);
    const lowerName = file.name.toLowerCase();
    const isStreamableWav = lowerName.endsWith('.wav');
    const isCompressed = this.isCompressedAudio(file);
    // Size-based estimates underestimate low-bitrate MP3/Ogg (and FLAC, which
    // is not in the bitrate table), sending real >10s files to a full decode.
    // Compressed containers support lazy windowing for any duration; WAV and
    // AIFF keep the >10s threshold because their readers need a parsed header.
    const isAiff =
      /\.(aiff?|aifc)$/i.test(file.name) ||
      /^(audio\/(x-)?aiff?|audio\/(x-)?aifc)$/i.test(file.type);
    const useStreamer =
      isCompressed || ((isStreamableWav || isAiff) && estimatedSec > 10);
    let buffer: AudioBuffer | null = null;
    let duration = 0;
    let ss: SampleStreamer | null = null;
    let imported: ImportedAudio | null = null;
    let url = '';

    if (useStreamer) {
      ss = createSampleStreamer({
        maxResidentSeconds: 30,
        shortSampleThresholdSeconds: 10,
        auxAudio: this.auxAudio,
        onResidentChange: (resident, residentDuration) => {
          if (!imported || imported.sampleStreamer !== ss) return;
          imported.buffer = resident ?? null;
          imported.duration = residentDuration ?? imported.duration;
          imported.sampleRate =
            ss?.getResidentBuffer()?.sampleRate ?? imported.sampleRate;
          imported.channels =
            ss?.getResidentBuffer()?.numberOfChannels ?? imported.channels;
          if (resident) this.detectTempoFor(imported, resident);
          this.refreshImportedEntry(imported);
        },
      });
      buffer = null;
      duration = estimatedSec;
      url = URL.createObjectURL(file);
      if (isStreamableWav) {
        let attached = await ss.attachWavBlobSource(url, file);
        if (!attached) {
          const sourceBytes = await file.arrayBuffer();
          attached = ss.attachWavSource(url, sourceBytes);
        }
        if (attached) {
          ss.setPlayhead(0);
          buffer = ss.getResidentBuffer();
          duration = ss.getDuration();
        }
      } else if (isAiff) {
        let attached = await ss.attachAiffBlobSource(url, file);
        if (!attached) {
          const sourceBytes = await file.arrayBuffer();
          attached = ss.attachAiffSource(url, sourceBytes);
        }
        if (attached) {
          ss.setPlayhead(0);
          buffer = ss.getResidentBuffer();
          duration = ss.getDuration();
        }
      } else {
        const attached = await ss.attachCompressedSource(url, file);
        if (attached) {
          buffer = ss.getResidentBuffer();
          duration = ss.getDuration();
        }
      }
      if (!buffer) {
        ss.destroy();
        ss = null;
        if (url) URL.revokeObjectURL(url);
        url = '';
      }
    }
    if (!ss) {
      buffer = await this.fileLoader.decodeToAudioBuffer(ctx, file);
      duration = buffer.duration;
    }

    if (!url) url = URL.createObjectURL(file);

    imported = {
      id: `import_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: file.name.replace(/\.[^/.]+$/, ""),
      buffer,
      blob: file,
      url,
      duration,
      sampleRate: ss?.getSampleRate() ?? buffer?.sampleRate ?? 48000,
      channels: ss?.getChannelCount() ?? buffer?.numberOfChannels ?? 2,
      trimStart: 0,
      trimEnd: 1,
      gain: 1.0,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
      editedBlob: null,
      editedUrl: null,
      enhancedBuffer: null,
      enhancedPreset: null,
      sampleStreamer: ss,
    };

    // The match button needs a source tempo; estimate it instead of asking.
    this.detectTempoFor(imported, buffer);
    return imported;
  }

  /**
   * Import dropped files straight onto the arrangement at `bar`. Long
   * uncompressed WAV files keep their `SampleStreamer`, so a dropped 10-minute
   * bounce does not decode into one giant AudioBuffer.
   */
  async addDroppedFilesToArrangement(
    files: File[],
    bar: number,
  ): Promise<number> {
    let added = 0;
    for (const file of files) {
      try {
        const audio = await this.prepareImportedAudio(file);
        const streamer = audio.sampleStreamer;
        let buffer = audio.buffer ?? streamer?.getResidentBuffer() ?? null;
        let streamed = false;
        if (streamer && buffer === streamer.getResidentBuffer()) {
          streamer.setPlayhead(0);
          buffer = streamer.getResidentBuffer() ?? buffer;
          streamed = !!buffer && streamer.getTotalSeconds() > 0;
        }
        if (!buffer) {
          buffer = await this.fileLoader.decodeToAudioBuffer(
            this.audioEngine.ctx,
            file,
          );
        }
        if (!buffer) {
          streamer?.destroy();
          if (audio.url) URL.revokeObjectURL(audio.url);
          continue;
        }
        const clipLengthSeconds = streamed && streamer
          ? streamer.getRemainingSecondsFrom(0)
          : Math.max(0.001, buffer.duration);
        this.musicManager.addAudioTrack({
          id: "audio_" + Date.now() + "_" + added,
          name: audio.name || "Imported audio",
          color: "#0E7C7B",
          buffer,
          offset: bar,
          ...(streamed && streamer
            ? {
                clipStreamer: streamer,
                clipOriginSeconds: 0,
                clipLengthSeconds,
                clipSampleRate:
                  streamer.getSampleRate() || buffer.sampleRate || audio.sampleRate || 48000,
                clipChannels:
                  streamer.getChannelCount() || buffer.numberOfChannels || audio.channels || 2,
              }
            : {}),
        });
        if (!streamed) {
          streamer?.destroy();
          if (audio.url) URL.revokeObjectURL(audio.url);
        }
        added++;
      } catch (e) {
        this.logger.warn(`Failed to import dropped file ${file.name}`, e);
      }
    }
    return added;
  }

  /** Keep an import-library entry in step with its streamer or probe result. */
  private refreshImportedEntry(target: ImportedAudio): void {
    const list = this.importedAudio();
    if (!list.some((item) => item.id === target.id)) return;
    const updated = list.map((item) =>
      item.id === target.id
        ? {
            ...item,
            buffer: target.buffer,
            sampleRate: target.sampleRate,
            channels: target.channels,
            duration: target.duration,
            detectedBpm: target.detectedBpm ?? item.detectedBpm ?? null,
          }
        : item,
    );
    this.importedAudio.set(updated);
    if (this.selectedAudio()?.id === target.id) {
      this.selectedAudio.set(updated.find((item) => item.id === target.id) ?? target);
    }
  }

  /**
   * Store a tempo estimate on an entry once decodable audio exists.
   *
   * Entries are mutated in place because the SampleStreamer keeps a reference
   * to them, so the signal is woken with a fresh array rather than a new object.
   */
  /** The usable estimate for a buffer, or null when it is not trustworthy. */
  private estimateTempo(buffer: AudioBuffer | null): number | null {
    const detection = detectTempoFromBuffer(buffer, { windowSeconds: 20 });
    if (!detection || detection.confidence < TEMPO_CONFIDENCE_FLOOR) return null;
    return detection.bpm;
  }

  private detectTempoFor(audio: ImportedAudio, buffer: AudioBuffer | null): void {
    if (!buffer || audio.detectedBpm != null) return;
    const bpm = this.estimateTempo(buffer);
    if (bpm == null) return;
    audio.detectedBpm = bpm;
    this.importedAudio.set([...this.importedAudio()]);
  }

  /**
   * Duration estimate used to choose the bounded streaming path. A WAV carries
   * its real byte rate in the fmt chunk, so read that instead of assuming
   * stereo PCM: a 12s mono WAV is only 1.15 MB and a size-based stereo guess
   * routed it through a full decode, never creating a SampleStreamer.
   *
   * Chunks are walked rather than read at fixed offsets: metadata such as a
   * LIST or JUNK chunk may legally sit before `fmt `, and the old fixed offset
   * then read a byte rate out of unrelated bytes.
   */
  private async estimateDurationFromFile(file: File): Promise<number> {
    const extension = file.name.split('.').pop()?.toLowerCase();
    const isAiffHeader =
      extension === 'aiff' ||
      extension === 'aif' ||
      extension === 'aifc' ||
      /^(audio\/(x-)?aiff?|audio\/(x-)?aifc)$/i.test(file.type);
    if (extension === 'wav' || isAiffHeader) {
      try {
        // Headers sit at the front; 64 KiB covers even chunk-heavy headers
        // without pulling a multi-megabyte audio body into memory.
        const header = new DataView(
          await file.slice(0, Math.min(file.size, 65_536)).arrayBuffer(),
        );
        if (extension === 'wav') {
          const tag = (at: number) =>
            String.fromCharCode(
              header.getUint8(at),
              header.getUint8(at + 1),
              header.getUint8(at + 2),
              header.getUint8(at + 3),
            );
          if (
            header.byteLength >= 12 &&
            tag(0) === 'RIFF' &&
            tag(8) === 'WAVE'
          ) {
            let byteRate = 0;
            let dataBytes: number | null = null;
            let offset = 12;
            while (offset + 8 <= header.byteLength) {
              const id = tag(offset);
              const size = header.getUint32(offset + 4, true);
              const body = offset + 8;
              if (id === 'fmt ' && size >= 12 && body + 12 <= header.byteLength) {
                byteRate = header.getUint32(body + 8, true);
              } else if (id === 'data') {
                dataBytes = size;
                // `fmt ` must precede `data`; if it did not, the fallback below
                // still estimates from the file size instead of trusting zero.
                if (byteRate > 0) break;
              }
              // RIFF chunks are word-aligned; an odd body has one pad byte.
              const next = body + size + (size % 2);
              if (next <= offset) break;
              offset = next;
            }
            if (byteRate > 0) {
              const payload = dataBytes ?? Math.max(0, file.size - 44);
              return Math.max(1, payload / byteRate);
            }
          }
        } else {
          const aiff = parseAiffHeader(header.buffer as ArrayBuffer, {
            allowTruncated: true,
          });
          if (aiff) {
            return Math.max(1, aiff.frameCount / aiff.sampleRate);
          }
        }
      } catch {
        // Fall through to the conservative size estimate.
      }
    }
    const compressedBitrate = /^(mp3|ogg|m4a|aac)$/.test(extension ?? '') ? 192_000 : null;
    // Unknown WAVs keep the typical stereo PCM16 assumption; compressed files
    // use their nominal bitrate and everything else a stereo 24-bit rate.
    const bytesPerSecond = compressedBitrate ? compressedBitrate / 8 :
      extension === 'wav' ? 192_000 : 384_000;
    return Math.max(1, file.size / bytesPerSecond);
  }

  /** Compressed containers cannot be window-decoded by byte offset safely. */
  private isCompressedAudio(file: File): boolean {
    return /\.(mp3|ogg|flac|m4a)$/i.test(file.name) ||
      /^(audio\/(mpeg|ogg|flac|mp4|aac)|application\/ogg)$/i.test(file.type);
  }

  /**
   * Time-stretch an imported audio buffer by `ratio` (1 = unchanged) and
   * return a rebuilt AudioBuffer. Powers tempo-matching and sample pitching.
   */
  stretchBuffer(
    buffer: AudioBuffer,
    ratio: number,
    options: { windowSize?: number } = {},
  ): AudioBuffer {
    const ctx = this.audioEngine.ctx;
    const channels = buffer.numberOfChannels;
    const stretchedLen = Math.max(1, Math.ceil(buffer.length * ratio));
    const out = ctx.createBuffer(channels, stretchedLen, buffer.sampleRate);
    for (let ch = 0; ch < channels; ch++) {
      const data = this.stretch.timeStretch(buffer.getChannelData(ch), ratio, {
        windowSize: options.windowSize,
      });
      // copyToChannel throws if the WSOLA output is even a few frames longer
      // than the precomputed buffer length — copy through getChannelData and
      // truncate instead.
      const target = out.getChannelData(ch);
      target.set(
        (data as Float32Array<ArrayBuffer>).subarray(0, target.length),
      );
    }
    return out;
  }

  /** Pitch-shift an imported buffer by semitones while preserving duration. */
  pitchShiftBuffer(buffer: AudioBuffer, semitones: number): AudioBuffer {
    const ctx = this.audioEngine.ctx;
    const channels = buffer.numberOfChannels;
    const out = ctx.createBuffer(
      channels,
      Math.max(1, buffer.length),
      buffer.sampleRate,
    );
    for (let ch = 0; ch < channels; ch++) {
      const data = this.stretch.pitchShift(
        buffer.getChannelData(ch),
        semitones,
      );
      const target = out.getChannelData(ch);
      target.set(
        (data as Float32Array<ArrayBuffer>).subarray(0, target.length),
      );
    }
    return out;
  }

  /** Tempo-match: stretch so audio recorded at `sourceBpm` plays at `targetBpm`. */
  tempoMatchBuffer(
    buffer: AudioBuffer,
    sourceBpm: number,
    targetBpm: number,
  ): AudioBuffer {
    const ratio = sourceBpm / targetBpm;
    return this.stretchBuffer(buffer, ratio);
  }

  /** Select an imported audio for editing */
  selectAudio(id: string) {
    const audio = this.importedAudio().find((a) => a.id === id);
    if (audio) this.selectedAudio.set(audio);
  }

  /** Remove an imported audio */
  removeAudio(id: string) {
    const target = this.importedAudio().find((a) => a.id === id);
    if (target) {
      URL.revokeObjectURL(target.url);
      if (target.editedUrl) URL.revokeObjectURL(target.editedUrl);
      this.appliedEditState.delete(id);
    }
    this.importedAudio.update((prev) => prev.filter((a) => a.id !== id));
    if (this.selectedAudio()?.id === id) {
      this.selectedAudio.set(this.importedAudio()[0] || null);
    }
  }

  /** Update trim start (normalized 0-1) */
  setTrimStart(value: number | string) {
    const num = typeof value === "string" ? parseFloat(value) : value;
    this.updateCurrentAudio({
      trimStart: Math.max(0, Math.min(num, this.selectedAudio()?.trimEnd ?? 1)),
    });
  }

  /** Update trim end (normalized 0-1) */
  setTrimEnd(value: number | string) {
    const num = typeof value === "string" ? parseFloat(value) : value;
    this.updateCurrentAudio({
      trimEnd: Math.max(this.selectedAudio()?.trimStart ?? 0, Math.min(num, 1)),
    });
  }

  /** Set gain multiplier */
  setGain(gain: number | string) {
    const num = typeof gain === "string" ? parseFloat(gain) : gain;
    this.updateCurrentAudio({ gain: Math.max(0, Math.min(2, num)) });
  }

  setStretchRatio(value: number | string) {
    const num = typeof value === "string" ? parseFloat(value) : value;
    this.updateCurrentAudio({ stretchRatio: Math.max(0.25, Math.min(4, num)) });
  }

  /**
   * Tempo-match the selected import to the project tempo. `sourceBpm` is the
   * tempo the file was recorded at (typed by the user); the resulting stretch
   * ratio is stored on the clip and applied by the offline edit render.
   */
  matchSelectedToProjectTempo(sourceBpm: number): number | null {
    const audio = this.selectedAudio();
    if (!audio || !Number.isFinite(sourceBpm) || sourceBpm <= 0) return null;
    const targetBpm = this.audioEngine.tempo?.() ?? 120;
    if (!Number.isFinite(targetBpm) || targetBpm <= 0) return null;
    const ratio = Math.max(0.25, Math.min(4, sourceBpm / targetBpm));
    this.setStretchRatio(ratio);
    return Math.round(ratio * 1000) / 1000;
  }

  /**
   * Transcribe the selected import into a new MIDI track.
   *
   * The selected trim, tempo stretch and pitch shift are applied first, so the
   * notes describe what the artist hears rather than the raw file. Long sources
   * are capped to a phrase-length window; a monophonic transcriber is the honest
   * scope here — chords and drums need a different model.
   *
   * Returns the number of notes written (0 when there was nothing usable).
   */
  async transcribeSelectedToMidi(): Promise<number> {
    if (this.isTranscribing()) return 0;
    const audio = this.selectedAudio();
    if (!audio) {
      this.snackbar.warning("Select an imported audio file first");
      return 0;
    }
    const boundedBlob = this.boundedTranscriptionBlob(audio);
    const prepared = boundedBlob ? null : this.transcriptionSource(audio);
    if (!boundedBlob && !prepared) {
      this.snackbar.info("No decoded audio is available to transcribe");
      return 0;
    }

    this.isTranscribing.set(true);
    try {
      let notes: TranscribedNote[];
      let truncated = false;
      if (boundedBlob) {
        const trimStart = Math.max(0, Math.min(1, audio.trimStart ?? 0));
        const trimEnd = Math.max(0, Math.min(1, audio.trimEnd ?? 1));
        const startSeconds = trimStart * (audio.duration || 0);
        const selectionEnd = trimEnd * (audio.duration || 0);
        const endSeconds = Math.min(
          selectionEnd,
          startSeconds + MAX_TRANSCRIBE_SECONDS,
        );
        truncated =
          selectionEnd - startSeconds > MAX_TRANSCRIBE_SECONDS + 1e-6;
        const bounded = await transcribeBlobMonophonic(
          boundedBlob,
          {},
          { startSeconds, endSeconds },
        );
        if (bounded) {
          notes = bounded;
        } else {
          const fallback = this.transcriptionSource(audio);
          if (!fallback) {
            this.snackbar.info("No decoded audio is available to transcribe");
            return 0;
          }
          notes = transcribeMonophonic(fallback.buffer);
          truncated = fallback.truncated;
        }
      } else {
        notes = transcribeMonophonic(prepared!.buffer);
        truncated = prepared!.truncated;
      }
      if (notes.length === 0) {
        this.snackbar.info("No clear pitch found in this audio");
        return 0;
      }

      const trackId = this.musicManager.addTrack(
        `MIDI · ${audio.name}`,
        "grand-piano",
        "midi",
      );
      if (!trackId) {
        this.snackbar.warning(
          "Track limit reached — free a channel, then transcribe again",
        );
        return 0;
      }

      const tempo = this.audioEngine.tempo?.() ?? 120;
      const stepSeconds = 60 / Math.max(20, tempo) / 4;
      const stamp = Date.now();
      const mapped = notes.map((note, index) => ({
        id: `midi_${stamp}_${index}`,
        midi: note.midi,
        step: Math.max(0, Math.round(note.startSec / stepSeconds)),
        length: Math.max(1, Math.round(note.durationSec / stepSeconds)),
        velocity: note.velocity,
      }));

      // One history step for the whole phrase, not one per detected note.
      this.musicManager.replaceTrackNotes(trackId, mapped, "Transcribe Audio");
      this.snackbar.success(
        `Transcribed ${mapped.length} note${mapped.length === 1 ? "" : "s"} to MIDI${
          truncated ? ` (first ${MAX_TRANSCRIBE_SECONDS}s)` : ""
        }`,
      );
      return mapped.length;
    } catch (e) {
      this.logger.error("Audio-to-MIDI failed", e);
      this.snackbar.error("Could not transcribe this audio");
      return 0;
    } finally {
      this.isTranscribing.set(false);
    }
  }

  setPitchSemitones(value: number | string) {
    const num = typeof value === "string" ? parseFloat(value) : value;
    this.updateCurrentAudio({
      pitchSemitones: Math.max(-12, Math.min(12, num)),
    });
  }

  setFadeIn(value: number | string) {
    const num = typeof value === "string" ? parseFloat(value) : value;
    this.updateCurrentAudio({ fadeIn: Math.max(0, Math.min(0.5, num)) });
  }

  setFadeOut(value: number | string) {
    const num = typeof value === "string" ? parseFloat(value) : value;
    this.updateCurrentAudio({ fadeOut: Math.max(0, Math.min(0.5, num)) });
  }

  setLoopStart(value: number | string) {
    const num = typeof value === "string" ? parseFloat(value) : value;
    this.updateCurrentAudio({
      loopStart: Math.max(0, Math.min(num, this.selectedAudio()?.loopEnd ?? 1)),
    });
  }

  setLoopEnd(value: number | string) {
    const num = typeof value === "string" ? parseFloat(value) : value;
    this.updateCurrentAudio({
      loopEnd: Math.max(this.selectedAudio()?.loopStart ?? 0, Math.min(num, 1)),
    });
  }

  toggleNormalize(value?: boolean) {
    const next = value ?? !this.selectedAudio()?.normalize;
    this.updateCurrentAudio({ normalize: !!next });
  }

  cancelEdits(): void {
    const current = this.selectedAudio();
    if (!current) return;
    const applied = this.appliedEditState.get(current.id);
    if (!applied) return;
    this.updateCurrentAudio(applied);
  }

  resetEdits(): void {
    this.updateCurrentAudio({
      trimStart: 0,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      loopStart: 0,
      loopEnd: 1,
      normalize: false,
    });
  }

  /** Apply current trim + gain edits and produce edited Blob */
  applyEdits(): Promise<Blob | null> {
    const audio = this.selectedAudio();
    if (!audio) return Promise.resolve(null);

    const ctx = this.audioEngine.ctx;
    // Enhancements are non-destructive: render the enhanced source when one
    // exists, otherwise the original decoded import (or resident window).
    const buffer =
      audio.enhancedBuffer ??
      audio.buffer ??
      audio.sampleStreamer?.getResidentBuffer() ??
      null;
    if (!buffer) return Promise.resolve(null);
    const sr = buffer.sampleRate;
    const channels = buffer.numberOfChannels;

    // Calculate sample range
    const totalSamples = buffer.length;
    const startSample = Math.floor(totalSamples * audio.trimStart);
    const endSample = Math.ceil(totalSamples * audio.trimEnd);
    const newLength = endSample - startSample;

    if (newLength <= 0) return Promise.resolve(null);

    // Create new buffer with trimmed audio
    const trimmedBuffer = ctx.createBuffer(channels, newLength, sr);
    for (let ch = 0; ch < channels; ch++) {
      const srcData = buffer.getChannelData(ch);
      const dstData = trimmedBuffer.getChannelData(ch);
      for (let i = 0; i < newLength; i++) {
        dstData[i] = srcData[startSample + i];
      }
    }

    let processedBuffer = trimmedBuffer;
    if (Math.abs(audio.stretchRatio - 1) > 0.001) {
      processedBuffer = this.stretchBuffer(processedBuffer, audio.stretchRatio);
    }
    if (Math.abs(audio.pitchSemitones) > 0.001) {
      processedBuffer = this.pitchShiftBuffer(
        processedBuffer,
        audio.pitchSemitones,
      );
    }

    this.applyGainFadeAndNormalize(processedBuffer, audio);

    // Encode to WAV
    const interleaved = this.interleaveChannels(processedBuffer);
    const wavBlob = this.createWavBlob(
      interleaved,
      processedBuffer.sampleRate,
      processedBuffer.numberOfChannels,
    );
    const editedUrl = URL.createObjectURL(wavBlob);
    if (audio.editedUrl) URL.revokeObjectURL(audio.editedUrl);

    const edited = {
      ...audio,
      trimStart: audio.trimStart,
      trimEnd: audio.trimEnd,
      gain: audio.gain,
      editedBlob: wavBlob,
      editedUrl,
    };

    this.selectedAudio.set(edited);
    this.importedAudio.update((prev) =>
      prev.map((a) => (a.id === audio.id ? edited : a)),
    );
    this.appliedEditState.set(audio.id, this.snapshot(edited));

    this.snackbar.success("Audio edits applied");
    return Promise.resolve(wavBlob);
  }

  /** Export edited audio as WAV download */
  exportEditedAudio() {
    const audio = this.selectedAudio();
    if (!audio) return;

    this.applyEdits().then((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${audio.name}_edited.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    });
  }

  // ── Quality enhancement (offline, non-destructive) ──────────────

  setEnhancePreset(preset: EnhancePreset): void {
    if (ENHANCE_PRESETS.some((p) => p.id === preset)) {
      this.enhancePreset.set(preset);
    }
  }

  /**
   * Render an enhanced copy of the selected import offline: rumble high-pass →
   * warmth shelf → presence → air → glue compression → true-peak normalize.
   * The original buffer is preserved so `clearEnhancement()` can undo it.
   */
  async enhanceQuality(preset?: EnhancePreset): Promise<Blob | null> {
    const audio = this.selectedAudio();
    if (!audio || this.isEnhancing()) return null;

    const config =
      ENHANCE_PRESETS.find((p) => p.id === (preset ?? this.enhancePreset())) ??
      ENHANCE_PRESETS[0];

    const OfflineCtor: any =
      (globalThis as any).OfflineAudioContext ??
      (globalThis as any).webkitOfflineAudioContext;
    if (typeof OfflineCtor !== "function") {
      this.snackbar.warning(
        "Audio enhancement is unavailable in this environment",
      );
      return null;
    }

    this.isEnhancing.set(true);
    try {
      const source = audio.buffer;
      const offline: OfflineAudioContext = new OfflineCtor(
        source.numberOfChannels,
        source.length,
        source.sampleRate,
      );

      const input = offline.createBufferSource();
      input.buffer = source;

      const rumble = offline.createBiquadFilter();
      rumble.type = "highpass";
      rumble.frequency.value = config.highPassHz;
      rumble.Q.value = 0.7;

      const warmth = offline.createBiquadFilter();
      warmth.type = "lowshelf";
      warmth.frequency.value = 220;
      warmth.gain.value = config.lowShelfDb;

      const presence = offline.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = config.presenceHz;
      presence.Q.value = 1.1;
      presence.gain.value = config.presenceDb;

      const air = offline.createBiquadFilter();
      air.type = "highshelf";
      air.frequency.value = config.airHz;
      air.gain.value = config.airDb;

      const glue = offline.createDynamicsCompressor();
      glue.threshold.value = config.compThresholdDb;
      glue.knee.value = 12;
      glue.ratio.value = config.compRatio;
      glue.attack.value = 0.008;
      glue.release.value = 0.18;

      input
        .connect(rumble)
        .connect(warmth)
        .connect(presence)
        .connect(air)
        .connect(glue)
        .connect(offline.destination);
      input.start();

      const rendered = await offline.startRendering();
      this.applyPeakNormalize(rendered, config.targetPeakDb);

      const wav = this.createWavBlob(
        this.interleaveChannels(rendered),
        rendered.sampleRate,
        rendered.numberOfChannels,
      );
      const url = URL.createObjectURL(wav);
      if (audio.editedUrl) URL.revokeObjectURL(audio.editedUrl);

      this.updateCurrentAudio({
        duration: rendered.duration,
        editedBlob: wav,
        editedUrl: url,
        enhancedBuffer: rendered,
        enhancedPreset: config.id,
      });
      this.snackbar.success(`Enhanced audio: ${config.label}`);
      return wav;
    } catch (e) {
      this.logger.error("Audio enhancement failed", e);
      this.snackbar.error("Could not enhance this audio file");
      return null;
    } finally {
      this.isEnhancing.set(false);
    }
  }

  /** Drop the enhancement and hand the original import back to the editor. */
  clearEnhancement(): void {
    const audio = this.selectedAudio();
    if (!audio || !audio.enhancedBuffer) return;
    if (audio.editedUrl) URL.revokeObjectURL(audio.editedUrl);
    this.updateCurrentAudio({
      duration: audio.buffer.duration,
      editedBlob: null,
      editedUrl: null,
      enhancedBuffer: null,
      enhancedPreset: null,
    });
    this.snackbar.info("Restored the original audio");
  }

  /** Scale a rendered buffer to `targetPeakDb` using its true sample peak. */
  private applyPeakNormalize(buffer: AudioBuffer, targetPeakDb: number): void {
    let peak = 0;
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        const abs = Math.abs(data[i]);
        if (abs > peak) peak = abs;
      }
    }
    if (!(peak > 1e-6)) return;

    const gain = Math.pow(10, targetPeakDb / 20) / peak;
    if (!Number.isFinite(gain) || gain <= 0) return;

    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) data[i] *= gain;
    }
  }

  /** Get waveform data (decimated) for canvas rendering */
  getWaveformData(audio: ImportedAudio, width: number): number[] {
    const buffer =
      audio.enhancedBuffer ??
      audio.buffer ??
      audio.sampleStreamer?.getResidentBuffer() ??
      null;
    if (!buffer) return [];
    const data = buffer.getChannelData(0);
    const step = Math.max(1, Math.floor(data.length / width));
    const waveform: number[] = [];
    for (let i = 0; i < width; i++) {
      let sum = 0;
      let count = 0;
      for (let j = 0; j < step && i * step + j < data.length; j++) {
        sum += Math.abs(data[i * step + j]);
        count++;
      }
      waveform.push(count > 0 ? sum / count : 0);
    }
    return waveform;
  }

  /** Render waveform onto a canvas */
  renderWaveform(
    canvas: HTMLCanvasElement,
    waveform: number[],
    color: string = "#0E7C7B",
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Waveform background
    ctx.fillStyle = "rgba(14, 124, 123, 0.06)";
    ctx.fillRect(0, 0, w, h);

    // Center line
    const midY = h / 2;
    ctx.strokeStyle = "rgba(61, 53, 42, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    // Draw waveform bars
    const barW = Math.max(1, Math.floor(w / waveform.length));
    ctx.fillStyle = color;
    for (let i = 0; i < waveform.length; i++) {
      const val = waveform[i];
      const barH = val * midY * 0.9;
      const x = i * barW;
      ctx.fillRect(x, midY - barH, barW - 1, barH * 2);
    }
  }

  /** Trim region highlight on waveform canvas */
  renderTrimRegion(
    canvas: HTMLCanvasElement,
    audio: ImportedAudio,
    _waveform: number[],
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;

    // Dim regions outside trim
    ctx.fillStyle = "rgba(31, 26, 18, 0.25)";
    ctx.fillRect(0, 0, w * audio.trimStart, h);
    ctx.fillRect(w * audio.trimEnd, 0, w - w * audio.trimEnd, h);

    // Trim boundary lines
    ctx.strokeStyle = "#D97706";
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(w * audio.trimStart, 0);
    ctx.lineTo(w * audio.trimStart, h);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(w * audio.trimEnd, 0);
    ctx.lineTo(w * audio.trimEnd, h);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /**
   * Add imported audio as a real arrangement track. Applies the trim/gain
   * edits when the passed audio is the current edit target, re-decodes the
   * edited WAV into an AudioBuffer, and adds it as an audio track with a
   * playable clip (cached in the music manager's `stemAudioCache` so it
   * survives undo/redo).
   */
  addToProject(audio: ImportedAudio) {
    const isUnmodified =
      audio.trimStart === 0 &&
      audio.trimEnd === 1 &&
      audio.gain === 1 &&
      Math.abs(audio.stretchRatio - 1) <= 0.001 &&
      Math.abs(audio.pitchSemitones) <= 0.001 &&
      audio.fadeIn === 0 &&
      audio.fadeOut === 0 &&
      !audio.normalize &&
      !audio.enhancedBuffer;

    const addTrack = (
      buffer: AudioBuffer,
      streamer: SampleStreamer | null = null,
      originSecondsOverride?: number,
    ) => {
      const originSeconds = streamer
        ? originSecondsOverride ??
          Math.max(0, (audio.trimStart || 0) * (audio.duration || buffer.duration))
        : 0;
      const clipLengthSeconds = streamer
        ? streamer.getRemainingSecondsFrom(originSeconds)
        : Math.max(
            0.001,
            buffer.duration || (audio.duration * Math.max(0.01, (audio.trimEnd ?? 1) - (audio.trimStart ?? 0))),
          );
      this.musicManager.addAudioTrack({
        id: "audio_" + Date.now(),
        name: audio.name,
        color: "#0E7C7B",
        buffer,
        offset: 0,
        ...(streamer
          ? {
              clipStreamer: streamer,
              clipOriginSeconds: originSeconds,
              clipLengthSeconds,
              clipSampleRate: streamer.getSampleRate() || buffer.sampleRate || audio.sampleRate || 48000,
              clipChannels: streamer.getChannelCount() || buffer.numberOfChannels || audio.channels || 2,
            }
          : {}),
      });
      this.snackbar.success(`Added "${audio.name}" as new track`);
    };

    const resolveFallbackBuffer = async (): Promise<AudioBuffer | null> => {
      if (audio.enhancedBuffer) return audio.enhancedBuffer;
      if (audio.buffer) return audio.buffer;
      if (audio.sampleStreamer) {
        audio.sampleStreamer.setPlayhead(0);
        const resident = audio.sampleStreamer.getResidentBuffer();
        if (resident) return resident;
      }
      if (audio.editedBlob) {
        try {
          const ab = await audio.editedBlob.arrayBuffer();
          return await resampleToRate(
            this.audioEngine.ctx,
            await this.audioEngine.ctx.decodeAudioData(ab),
            this.audioEngine.ctx.sampleRate,
          );
        } catch {
          // continue to blob fallback
        }
      }
      if (audio.blob) {
        try {
          const decoded = await this.fileLoader.decodeToAudioBuffer(
            this.audioEngine.ctx,
            audio.blob as File,
          );
          if (audio.sampleStreamer && !audio.sampleStreamer.getResidentBuffer()) {
            const chs = Math.max(1, decoded.numberOfChannels);
            const planar = new Float32Array(decoded.length * chs);
            for (let ch = 0; ch < chs; ch++) {
              planar.set(decoded.getChannelData(ch), ch * decoded.length);
            }
            audio.sampleStreamer.attachSource(
              audio.url,
              planar.buffer,
              decoded.sampleRate,
              chs,
            );
            audio.sampleStreamer.setPlayhead(0);
          }
          return audio.sampleStreamer?.getResidentBuffer() ?? decoded;
        } catch {
          return null;
        }
      }
      return null;
    };

    // Not the current edit target — add whatever buffer we have (full decode
    // for short samples, or the resident window for long imports).
    if (this.selectedAudio()?.id !== audio.id) {
      const immediate =
        audio.enhancedBuffer ??
        audio.buffer ??
        audio.sampleStreamer?.getResidentBuffer() ??
        null;
      if (immediate) {
        const streamOriginal = !!audio.sampleStreamer && isUnmodified &&
          immediate === audio.sampleStreamer.getResidentBuffer();
        addTrack(immediate, streamOriginal ? audio.sampleStreamer : null);
        return;
      }
      void resolveFallbackBuffer()
        .then((resolved) => {
          if (resolved) addTrack(resolved);
        })
        .catch(() => {
          this.logger.warn(
            `Could not resolve a playable buffer for "${audio.name}" when adding to the arrangement`,
          );
        });
      return;
    }

    // Long imports with default (untouched) trim/gain/stretch/pitch settings can
    // be added directly from their resident window without an extra WAV encode/decode
    // round-trip.
    if (audio.sampleStreamer && isUnmodified) {
      const resident = audio.sampleStreamer.getResidentBuffer() ?? audio.buffer;
      if (resident) {
        addTrack(resident, audio.sampleStreamer);
        return;
      }
    }

    this.applyEdits().then(async (blob) => {
      if (!blob) {
        const fallback = await resolveFallbackBuffer();
        if (fallback) addTrack(fallback);
        return;
      }
      try {
        const editedStreamer = await createBlobSampleStreamer(blob);
        if (editedStreamer) {
          const resident = editedStreamer.getResidentBuffer();
          if (resident) {
            addTrack(resident, editedStreamer, 0);
            return;
          }
          editedStreamer.destroy();
        }
      } catch (e) {
        this.logger.warn("Edited audio could not be streamed; decoding", e);
      }
      let buffer =
        audio.enhancedBuffer ??
        audio.buffer ??
        audio.sampleStreamer?.getResidentBuffer() ??
        null;
      try {
        const arrayBuffer = await blob.arrayBuffer();
        buffer = await resampleToRate(
          this.audioEngine.ctx,
          await this.audioEngine.ctx.decodeAudioData(arrayBuffer),
          this.audioEngine.ctx.sampleRate,
        );
      } catch (e) {
        // Edited re-decode failed (rare) — fall back to the unedited buffer
        // so the import still lands in the arrangement.
        this.logger.warn(
          "Re-decoding edited audio failed — using original buffer",
          e,
        );
      }
      if (!buffer) {
        buffer = await resolveFallbackBuffer();
      }
      if (buffer) {
        addTrack(buffer);
      }
    });
  }

  /**
   * Reverse the currently selected imported audio in place. Only operates on
   * clips that have a decodable AudioBuffer (short samples and the decoded
   * fallback for long imports); streamed-only long imports are intentionally
   * a no-op because a SampleStreamer cannot be replayed backwards without
   * breaking its referential-window guarantees.
   *
   * The reversal is durable: the edited Blob is rewritten so subsequent edits,
   * re-decodes and add-to-project both see the backwards material, and the
   * ImportedAudio flags record that the on-disk representation is already
   * reversed so applyEdits does not try to reverse it again.
   */
  reverseSelectedAudio(): void {
    const current = this.selectedAudio();
    if (!current) return;

    // Streamed-only long imports cannot be reversed in place.
    if (current.sampleStreamer && !current.buffer && !current.enhancedBuffer) {
      this.logger.info(
        `Skipping in-place reverse for streamed-only import "${current.name}"`,
      );
      return;
    }

    const source =
      current.enhancedBuffer ??
      current.buffer ??
      null;

    if (!source) {
      this.logger.warn(
        `Cannot reverse "${current.name}" — no decodable buffer available`,
      );
      return;
    }

    const reversed = this.audioEngine.reverseBuffer(
      source,
      (channelIndex, src) => src.getChannelData(channelIndex).slice().reverse(),
    );

    // Rewrite the edited blob so the reversed PCM survives re-decode and
    // add-to-project. The interleaving helper on this service is private and
    // mirrors the WAV writer's layout, so reuse it.
    const interleaved = this.interleaveChannels(reversed);
    const newBlob = this.createWavBlob(
      interleaved,
      reversed.sampleRate,
      reversed.numberOfChannels,
    );

    if (current.editedBlob) {
      URL.revokeObjectURL(current.editedUrl ?? '');
    }
    const newUrl = URL.createObjectURL(newBlob);
    this.updateCurrentAudio({
      editedBlob: newBlob,
      editedUrl: newUrl,
      enhancedBuffer: null,
      enhancedPreset: null,
      trimStart: 0,
      trimEnd: 1,
      gain: 1,
      stretchRatio: 1,
      pitchSemitones: 0,
      fadeIn: 0,
      fadeOut: 0,
      normalize: false,
      loopStart: 0,
      loopEnd: 0,
    });

    // Mark the import as already reversed so applyEdits() does not attempt to
    // reverse it again on the next edit round-trip.
    const canonical = this.selectedAudio();
    if (canonical) {
      (canonical as any).importReversedFlag = true;
    }

    this.snackbar.success(`Reversed "${current.name}"`);
  }

  /** Clear all imported audio */
  clearAll() {
    this.importedAudio().forEach((audio) => {
      URL.revokeObjectURL(audio.url);
      if (audio.editedUrl) URL.revokeObjectURL(audio.editedUrl);
      // Also detach the sample streamer if present.
      if (audio.sampleStreamer) {
        audio.sampleStreamer.destroy();
      }
    });
    this.importedAudio.set([]);
    this.selectedAudio.set(null);
    this.appliedEditState.clear();
  }

  // ── Private helpers ─────────────────────────────────

  private updateCurrentAudio(partial: Partial<ImportedAudio>) {
    const current = this.selectedAudio();
    if (!current) return;
    const updated = { ...current, ...partial };
    this.selectedAudio.set(updated);
    this.importedAudio.update((prev) =>
      prev.map((a) => (a.id === current.id ? updated : a)),
    );
  }

  /**
   * Source blob for bounded transcription when no rendered edits or pitch/time
   * processing stands between the artist and the original audio. Null keeps
   * the existing buffer-based path for enhanced, stretched, pitched, reversed
   * or already edited imports.
   */
  private boundedTranscriptionBlob(audio: ImportedAudio): Blob | null {
    if (audio.editedBlob || audio.enhancedBuffer) return null;
    if (Math.abs((audio.stretchRatio ?? 1) - 1) > 0.001) return null;
    if (Math.abs(audio.pitchSemitones ?? 0) > 0.001) return null;
    return audio.blob && audio.blob.size > 0 ? audio.blob : null;
  }

  /**
   * Build the buffer the transcriber should hear: the enhanced render when one
   * exists, trimmed to the selection, then stretched and pitch-shifted. The
   * source is never mutated.
   */
  private transcriptionSource(
    audio: ImportedAudio,
  ): { buffer: AudioBuffer; truncated: boolean } | null {
    const raw =
      audio.enhancedBuffer ??
      audio.buffer ??
      audio.sampleStreamer?.getResidentBuffer() ??
      null;
    if (!raw || raw.length === 0) return null;

    let buffer = raw;
    const trimStart = Math.max(0, Math.min(1, audio.trimStart ?? 0));
    const trimEnd = Math.max(0, Math.min(1, audio.trimEnd ?? 1));
    const startFrame = Math.floor(raw.length * trimStart);
    const endFrame = Math.ceil(raw.length * trimEnd);
    if (endFrame > startFrame && (startFrame > 0 || endFrame < raw.length)) {
      buffer = this.sliceBuffer(raw, startFrame, endFrame);
    }

    if (Math.abs((audio.stretchRatio ?? 1) - 1) > 0.001) {
      buffer = this.stretchBuffer(buffer, audio.stretchRatio);
    }
    if (Math.abs(audio.pitchSemitones ?? 0) > 0.001) {
      buffer = this.pitchShiftBuffer(buffer, audio.pitchSemitones);
    }

    const maxFrames = Math.max(
      1,
      Math.floor(MAX_TRANSCRIBE_SECONDS * buffer.sampleRate),
    );
    const residentWindowOnly =
      !!audio.sampleStreamer &&
      audio.duration > MAX_TRANSCRIBE_SECONDS &&
      trimStart <= 0 &&
      trimEnd >= 1;
    const truncated = buffer.length > maxFrames || residentWindowOnly;
    if (buffer.length > maxFrames) {
      buffer = this.sliceBuffer(buffer, 0, maxFrames);
    }
    return { buffer, truncated };
  }

  /** Copy a frame range into a new buffer without touching the source. */
  private sliceBuffer(
    source: AudioBuffer,
    startFrame: number,
    endFrame: number,
  ): AudioBuffer {
    const start = Math.max(0, Math.min(startFrame, source.length));
    const end = Math.max(start + 1, Math.min(endFrame, source.length));
    const length = end - start;
    const out = this.audioEngine.ctx.createBuffer(
      source.numberOfChannels,
      length,
      source.sampleRate,
    );
    for (let ch = 0; ch < source.numberOfChannels; ch++) {
      out
        .getChannelData(ch)
        .set(source.getChannelData(ch).subarray(start, start + length));
    }
    return out;
  }

  private interleaveChannels(buffer: AudioBuffer): Float32Array {
    const chs = buffer.numberOfChannels;
    const len = buffer.length;
    const result = new Float32Array(len * chs);
    for (let ch = 0; ch < chs; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        result[i * chs + ch] = data[i];
      }
    }
    return result;
  }

  private createWavBlob(
    interleaved: Float32Array,
    sampleRate: number,
    channels: number,
  ): Blob {
    const numSamples = interleaved.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);
    const w = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++)
        view.setUint8(offset + i, str.charCodeAt(i));
    };
    w(0, "RIFF");
    view.setUint32(4, 36 + numSamples * 2, true);
    w(8, "WAVE");
    w(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    w(36, "data");
    view.setUint32(40, numSamples * 2, true);
    for (let i = 0; i < numSamples; i++) {
      const s = Math.max(-1, Math.min(1, interleaved[i]));
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buffer], { type: "audio/wav" });
  }

  private applyGainFadeAndNormalize(
    buffer: AudioBuffer,
    settings: ImportedAudio,
  ): void {
    const fadeInSamples = Math.floor(buffer.length * settings.fadeIn);
    const fadeOutSamples = Math.floor(buffer.length * settings.fadeOut);

    const applyShaping = (
      sample: number,
      index: number,
      total: number,
    ): number => {
      let value = sample * settings.gain;
      if (fadeInSamples > 0 && index < fadeInSamples) {
        value *= index / fadeInSamples;
      }
      if (fadeOutSamples > 0 && index >= total - fadeOutSamples) {
        value *= (total - index) / fadeOutSamples;
      }
      return value;
    };

    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        data[i] = applyShaping(data[i], i, data.length);
      }
    }

    if (settings.normalize) {
      let peak = 0;
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const data = buffer.getChannelData(ch);
        for (let i = 0; i < data.length; i++) {
          const abs = Math.abs(data[i]);
          if (abs > peak) peak = abs;
        }
      }
      if (peak > 0.00001) {
        const norm = 1 / peak;
        for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
          const data = buffer.getChannelData(ch);
          for (let i = 0; i < data.length; i++) data[i] *= norm;
        }
      }
    }
  }

  private snapshot(audio: ImportedAudio): EditSnapshot {
    return {
      trimStart: audio.trimStart,
      trimEnd: audio.trimEnd,
      gain: audio.gain,
      stretchRatio: audio.stretchRatio,
      pitchSemitones: audio.pitchSemitones,
      fadeIn: audio.fadeIn,
      fadeOut: audio.fadeOut,
      loopStart: audio.loopStart,
      loopEnd: audio.loopEnd,
      normalize: audio.normalize,
    };
  }
}
